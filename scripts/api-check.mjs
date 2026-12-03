import { createServer } from "node:http";

const mockProvider = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (
    req.url?.startsWith("/ark/") &&
    process.env.MOCK_ARK_MODE === "fail"
  ) {
    res.writeHead(429, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "quota exhausted" } }));
    return;
  }
  if (!req.url?.endsWith("/chat/completions") || req.method !== "POST") {
    res.writeHead(404);
    res.end();
    return;
  }

  const parsed = JSON.parse(body || "{}");
  if (!parsed.model || !Array.isArray(parsed.messages)) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "invalid request" } }));
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
  });
  for (const content of ["你好呀～", "我是枝枝。"]) {
    res.write(
      `data: ${JSON.stringify({
        choices: [{ delta: { content }, finish_reason: null }],
      })}\n\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  res.write("data: [DONE]\n\n");
  res.end();
});

await new Promise((resolve) => mockProvider.listen(0, "127.0.0.1", resolve));
const mockAddress = mockProvider.address();
const mockPort =
  typeof mockAddress === "object" && mockAddress ? mockAddress.port : 0;

process.env.ARK_API_KEY = "test-ark-key";
process.env.ARK_MODEL = "test-ark-model";
process.env.ARK_BASE_URL = `http://127.0.0.1:${mockPort}/ark`;
process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
process.env.DEEPSEEK_MODEL = "test-deepseek-model";
process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${mockPort}/deepseek`;
process.env.AI_PRIMARY = "ark";
process.env.RATE_LIMIT_PER_MINUTE = "100";
delete process.env.MOCK_ARK_MODE;

const { chatHandler, healthHandler } = await import(
  "../lib/chat-handler.mjs"
);
const appServer = createServer(async (req, res) => {
  if (req.url === "/api/chat") {
    await chatHandler(req, res);
    return;
  }
  if (req.url === "/api/health") {
    healthHandler(req, res);
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => appServer.listen(0, "127.0.0.1", resolve));
const appAddress = appServer.address();
const appPort =
  typeof appAddress === "object" && appAddress ? appAddress.port : 0;
const baseUrl = `http://127.0.0.1:${appPort}`;
const failures = [];

function assert(condition, message) {
  if (!condition) failures.push(message);
}

async function sendChat() {
  const response = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "chat",
      taskContext: "1. 测试待办",
      messages: [{ role: "user", content: "你好" }],
    }),
  });
  return { response, text: await response.text() };
}

try {
  const healthResponse = await fetch(`${baseUrl}/api/health`);
  const health = await healthResponse.json();
  assert(healthResponse.status === 200, "健康检查没有返回 200");
  assert(health.ok === true, "健康检查没有识别出已配置模型");
  assert(
    health.providers?.filter((provider) => provider.configured).length === 2,
    "健康检查没有识别两个模型",
  );

  const primary = await sendChat();
  assert(primary.response.status === 200, "主模型请求没有返回 200");
  assert(
    primary.response.headers.get("content-type")?.includes("text/event-stream"),
    "聊天接口没有返回 SSE",
  );
  assert(
    primary.text.includes('"provider":"ark"') ||
      primary.text.includes('"name":"ark"'),
    "主模型没有使用火山方舟",
  );
  assert(primary.text.includes("你好呀～"), "主模型流式内容缺失");
  assert(primary.text.includes("event: done"), "主模型没有发送完成事件");

  process.env.MOCK_ARK_MODE = "fail";
  const fallback = await sendChat();
  assert(fallback.response.status === 200, "备用模型请求没有返回 200");
  assert(
    fallback.text.includes('"provider_error"') ||
      fallback.text.includes("event: provider_error"),
    "备用模型没有收到主模型错误事件",
  );
  assert(
    fallback.text.includes('"name":"deepseek"'),
    "备用模型没有切换到 DeepSeek",
  );
  assert(fallback.text.includes("我是枝枝。"), "备用模型流式内容缺失");
  delete process.env.MOCK_ARK_MODE;

  const invalid = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "chat", messages: [] }),
  });
  assert(invalid.status === 400, "空聊天内容没有返回 400");

  const report = {
    ok: failures.length === 0,
    primaryProvider: "ark",
    fallbackProvider: "deepseek",
    failures,
  };
  console.log(JSON.stringify(report, null, 2));
  if (failures.length > 0) process.exitCode = 1;
} finally {
  await new Promise((resolve) => appServer.close(resolve));
  await new Promise((resolve) => mockProvider.close(resolve));
}
