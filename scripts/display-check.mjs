import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const browserCandidates = [
  process.env.EDGE_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const expectedModel = {
  bytes: 16_582_988,
  sha256: "d6447c3695c0e0867e88cde66de9371e83e3f7716921585d9284550a1fba9bf3",
};

const wait = (milliseconds) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));

async function findBrowser() {
  for (const candidate of browserCandidates) {
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // 继续检查下一个浏览器。
    }
  }
  throw new Error("未找到可用于显示检查的 Edge 或 Chrome。");
}

async function waitForDebugEndpoint(port) {
  const endpoint = `http://127.0.0.1:${port}/json/list`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(endpoint);
      if (response.ok) return response.json();
    } catch {
      // 浏览器仍在启动。
    }
    await wait(100);
  }
  throw new Error("浏览器调试端口没有及时就绪。");
}

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
};

async function startStaticServer() {
  const server = createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || "/", "http://127.0.0.1");
      if (requestUrl.pathname === "/api/health") {
        const body = JSON.stringify({
          ok: true,
          primary: "ark",
          providers: [
            {
              name: "ark",
              label: "火山方舟豆包",
              model: "mock-ark",
              configured: true,
            },
            {
              name: "deepseek",
              label: "DeepSeek",
              model: "mock-deepseek",
              configured: true,
            },
          ],
        });
        response.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "no-store",
        });
        response.end(body);
        return;
      }
      if (requestUrl.pathname === "/api/chat") {
        for await (const _chunk of request) {
          // 测试响应不依赖请求正文，只需读取到结束。
        }
        response.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        });
        response.write(
          `event: provider\ndata: ${JSON.stringify({
            name: "ark",
            label: "火山方舟豆包",
            fallback: false,
          })}\n\n`,
        );
        for (const content of ["你好呀～", "我是枝枝。"]) {
          await wait(20);
          response.write(
            `event: delta\ndata: ${JSON.stringify({ content })}\n\n`,
          );
        }
        response.write(
          `event: done\ndata: ${JSON.stringify({ provider: "ark" })}\n\n`,
        );
        response.end();
        return;
      }
      const relativePath =
        decodeURIComponent(requestUrl.pathname) === "/"
          ? "index.html"
          : decodeURIComponent(requestUrl.pathname).replace(/^\/+/, "");
      const filePath = resolve(projectRoot, normalize(relativePath));
      if (filePath !== projectRoot && !filePath.startsWith(projectRoot + sep)) {
        response.writeHead(403);
        response.end("Forbidden");
        return;
      }
      const fileInfo = await stat(filePath);
      if (!fileInfo.isFile()) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }
      response.writeHead(200, {
        "Content-Type":
          contentTypes[extname(filePath).toLowerCase()] ||
          "application/octet-stream",
        "Content-Length": fileInfo.size,
        "Cache-Control": "no-store",
      });
      createReadStream(filePath).pipe(response);
    } catch {
      response.writeHead(404);
      response.end("Not found");
    }
  });

  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

function createCdpClient(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  const runtimeErrors = [];
  let sequence = 0;

  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve: resolveRequest, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolveRequest(message.result);
      return;
    }

    if (message.method === "Runtime.exceptionThrown") {
      runtimeErrors.push(
        message.params?.exceptionDetails?.exception?.description ||
          message.params?.exceptionDetails?.text ||
          "Unknown runtime exception",
      );
    }

    if (
      message.method === "Log.entryAdded" &&
      message.params?.entry?.level === "error"
    ) {
      runtimeErrors.push(message.params.entry.text);
    }
  });

  const ready = new Promise((resolveReady, reject) => {
    socket.addEventListener("open", resolveReady, { once: true });
    socket.addEventListener(
      "error",
      () => reject(new Error("无法连接浏览器调试会话。")),
      { once: true },
    );
  });

  function call(method, params = {}) {
    return new Promise((resolveRequest, reject) => {
      sequence += 1;
      pending.set(sequence, { resolve: resolveRequest, reject });
      socket.send(JSON.stringify({ id: sequence, method, params }));
    });
  }

  return { ready, call, runtimeErrors, close: () => socket.close() };
}

async function evaluate(client, expression) {
  const result = await client.call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || "页面脚本执行失败。");
  }
  return result.result?.value;
}

function addFailure(failures, condition, message) {
  if (!condition) failures.push(message);
}

async function main() {
  const browser = await findBrowser();
  const modelBuffer = await readFile(
    join(projectRoot, "assets", "pet-model.glb"),
  );
  const modelSha256 = createHash("sha256")
    .update(modelBuffer)
    .digest("hex");
  const profile = await mkdtemp(join(tmpdir(), "zhizhi-check-"));
  const port = 9300 + Math.floor(Math.random() * 400);
  let browserProcess;
  let client;
  let staticServer;

  try {
    staticServer = await startStaticServer();
    browserProcess = spawn(
      browser,
      [
        "--headless=new",
        "--no-first-run",
        "--disable-extensions",
        "--disable-background-networking",
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      {
        detached: false,
        stdio: "ignore",
        windowsHide: true,
      },
    );

    const targets = await waitForDebugEndpoint(port);
    const pageTarget = targets.find((target) => target.type === "page");
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("没有找到可检查的页面目标。");
    }

    client = createCdpClient(pageTarget.webSocketDebuggerUrl);
    await client.ready;
    await client.call("Runtime.enable");
    await client.call("Log.enable");
    await client.call("Page.enable");
    await client.call("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await client.call("Page.navigate", { url: `${staticServer.origin}/` });

    for (let attempt = 0; attempt < 80; attempt += 1) {
      const state = await evaluate(
        client,
        `({
          ready: document.body.dataset.model3dReady === "true",
          failed: document.querySelector("#petStage")?.classList.contains("model-failed")
        })`,
      );
      if (state.ready || state.failed) break;
      await wait(150);
    }
    await wait(500);
    await evaluate(
      client,
      `document.querySelector("#petBubble").classList.remove("is-visible"); true`,
    );
    await wait(60);
    const desktopScreenshot = await client.call("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    await writeFile(
      join(projectRoot, "pet-3d-desktop.png"),
      Buffer.from(desktopScreenshot.data, "base64"),
    );

    const desktop = await evaluate(
      client,
      `(() => {
        const app = document.querySelector("#app");
        const artwork = document.querySelector("#petArtwork");
        const canvas = document.querySelector("#petCanvas");
        const rect = canvas?.getBoundingClientRect();
        const check = window.__PET_DISPLAY_CHECK__;
        const model = window.__PET_3D_CHECK__;
        const extractCity = window.__ZHIZHI_CITY_EXTRACTOR__;
        const isWeatherQuery = window.__ZHIZHI_WEATHER_INTENT__;
        return {
          ready: document.body.dataset.appReady,
          state: app?.dataset.renderState,
          rendered: check?.rendered,
          mode: check?.mode,
          model3d: model?.loaded,
          modelBytes: model?.modelBytes,
          meshes: model?.meshes,
          triangles: model?.triangles,
          width: rect?.width || 0,
          height: rect?.height || 0,
          externalResources: performance
            .getEntriesByType("resource")
            .map((entry) => entry.name)
            .filter((name) => /^https?:/i.test(name) && !name.startsWith(location.origin)),
          localModelLoaded: performance
            .getEntriesByType("resource")
            .some((entry) => entry.name.endsWith("/assets/pet-model.glb")),
          fallbackVisible: getComputedStyle(artwork).visibility !== "hidden",
          cityExtraction: {
            plain: extractCity?.("青岛"),
            weatherSentence: extractCity?.("今天青岛天气怎么样"),
            cityAfterWeather: extractCity?.("天气青岛怎么样"),
            noCity: extractCity?.("今天天气怎么样"),
          },
          weatherIntent: {
            query: isWeatherQuery?.("今天青岛天气怎么样"),
            sourceQuestion: isWeatherQuery?.(
              "你在哪里查的，为什么和手机天气预报相差那么大",
            ),
            capabilityQuestion: isWeatherQuery?.("你能查天气吗"),
          },
        };
      })()`,
    );

    const interaction = await evaluate(
      client,
      `(async () => {
        const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        document.querySelector('.zone[data-zone="head"]').dispatchEvent(
          new MouseEvent("click", { bubbles: true })
        );
        const bubbleVisible = document.querySelector("#petBubble").classList.contains("is-visible");

        document.querySelector('[data-panel="chat"]').click();
        await pause(80);
        const chatOpen = document.querySelector("#chatPanel").classList.contains("is-open");

        document.querySelector('[data-close]').click();
        document.querySelector('[data-panel="tasks"]').click();
        await pause(80);
        const input = document.querySelector("#taskInput");
        input.value = "显示自检待办";
        document.querySelector("#taskForm").requestSubmit();
        await pause(80);
        const taskCreated = document.querySelector("#taskList").textContent.includes("显示自检待办");
        const taskPanelOpen = document.querySelector("#tasksPanel").classList.contains("is-open");

        document.querySelector("#tasksPanel [data-close]").click();
        document.querySelector('[data-panel="chat"]').click();
        await pause(80);
        document.querySelector("#chatInput").value = "你好";
        document.querySelector("#chatForm").requestSubmit();
        await pause(300);
        const aiReply = document.querySelector("#messageList").textContent.includes("我是枝枝");
        const providerStatus = document.querySelector("#aiStatusText").textContent;

        return {
          bubbleVisible,
          chatOpen,
          taskCreated,
          taskPanelOpen,
          aiReply,
          providerStatus,
        };
      })()`,
    );

    await evaluate(
      client,
      `document.querySelector("#tasksPanel [data-close]").click(); true`,
    );
    await wait(320);
    await client.call("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await wait(180);
    const mobileScreenshot = await client.call("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    await writeFile(
      join(projectRoot, "pet-3d-mobile.png"),
      Buffer.from(mobileScreenshot.data, "base64"),
    );

    const mobile = await evaluate(
      client,
      `(() => {
        const rect = document.querySelector("#petCanvas").getBoundingClientRect();
        return {
          width: rect.width,
          height: rect.height,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          ready: document.body.dataset.appReady,
        };
      })()`,
    );

    const failures = [];
    addFailure(failures, desktop.ready === "true", "桌面页面没有进入 ready 状态。");
    addFailure(failures, desktop.state === "ok", "桌面显示自检没有通过。");
    addFailure(failures, desktop.rendered === true, "桌宠未被判定为已渲染。");
    addFailure(failures, desktop.mode === "3d", "页面没有进入 3D 模式。");
    addFailure(failures, desktop.model3d === true, "原始 3D 模型没有成功加载。");
    addFailure(failures, desktop.modelBytes === expectedModel.bytes, "3D 模型文件大小不正确。");
    addFailure(
      failures,
      modelBuffer.length === expectedModel.bytes,
      "本地 GLB 文件大小不正确。",
    );
    addFailure(
      failures,
      modelSha256 === expectedModel.sha256,
      "本地 GLB 文件哈希与原始模型不一致。",
    );
    addFailure(failures, desktop.meshes >= 1, "3D 模型没有网格。");
    addFailure(failures, desktop.triangles > 0, "3D 模型三角形数量无效。");
    addFailure(failures, desktop.localModelLoaded, "浏览器没有加载本地 GLB 模型。");
    addFailure(failures, desktop.fallbackVisible === false, "3D 就绪后静态兜底仍然可见。");
    addFailure(failures, desktop.cityExtraction.plain === "青岛", "单独输入城市无法识别。");
    addFailure(
      failures,
      desktop.cityExtraction.weatherSentence === "青岛",
      "天气句子中的城市无法提取。",
    );
    addFailure(
      failures,
      desktop.cityExtraction.cityAfterWeather === "青岛",
      "天气关键词后面的城市无法提取。",
    );
    addFailure(failures, desktop.cityExtraction.noCity === null, "普通天气问题被误识别为城市。");
    addFailure(failures, desktop.weatherIntent.query === true, "正常天气问题没有触发天气查询。");
    addFailure(
      failures,
      desktop.weatherIntent.sourceQuestion === false,
      "询问天气来源被错误当成天气查询。",
    );
    addFailure(
      failures,
      desktop.weatherIntent.capabilityQuestion === false,
      "询问天气能力被错误当成天气查询。",
    );
    addFailure(failures, desktop.width >= 160, "桌宠宽度不足。");
    addFailure(failures, desktop.height >= 220, "桌宠高度不足。");
    addFailure(
      failures,
      desktop.externalResources.length === 0,
      `页面仍加载了外部资源：${desktop.externalResources.join(", ")}`,
    );
    addFailure(failures, interaction.bubbleVisible, "点击角色后气泡没有显示。");
    addFailure(failures, interaction.chatOpen, "聊天面板无法打开。");
    addFailure(failures, interaction.taskCreated, "待办无法添加。");
    addFailure(failures, interaction.taskPanelOpen, "待办面板无法打开。");
    addFailure(failures, interaction.aiReply, "浏览器没有显示 AI 流式回复。");
    addFailure(
      failures,
      interaction.providerStatus.includes("火山方舟豆包"),
      "页面没有显示已连接的 AI 服务。",
    );
    addFailure(failures, mobile.ready === "true", "手机尺寸下页面没有进入 ready 状态。");
    addFailure(failures, mobile.width >= 160, "手机尺寸下桌宠宽度不足。");
    addFailure(failures, mobile.height >= 220, "手机尺寸下桌宠高度不足。");
    addFailure(failures, client.runtimeErrors.length === 0, `运行错误：${client.runtimeErrors.join(" | ")}`);

    const report = {
      ok: failures.length === 0,
      desktop,
      originalModel: {
        bytes: modelBuffer.length,
        sha256: modelSha256,
        unchanged: modelSha256 === expectedModel.sha256,
      },
      interaction,
      mobile,
      failures,
    };
    console.log(JSON.stringify(report, null, 2));
    if (failures.length > 0) process.exitCode = 1;
  } finally {
    client?.close();
    browserProcess?.kill();
    await staticServer?.close();
    const resolvedProfile = resolve(profile);
    const resolvedTemp = resolve(tmpdir());
    const profileName = resolvedProfile.split(sep).at(-1) || "";
    if (
      resolvedProfile.startsWith(resolvedTemp + sep) &&
      profileName.startsWith("zhizhi-check-")
    ) {
      await wait(150);
      await rm(resolvedProfile, { recursive: true, force: true }).catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
