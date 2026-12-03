import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)));

function parseEnvFile(source) {
  const values = {};
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index < 1) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

async function loadLocalEnvironment() {
  for (const filename of [".env.local", ".env"]) {
    try {
      const source = await readFile(join(root, filename), "utf8");
      const values = parseEnvFile(source);
      for (const [key, value] of Object.entries(values)) {
        if (process.env[key] === undefined) process.env[key] = value;
      }
      return filename;
    } catch {
      // 继续检查下一个环境变量文件。
    }
  }
  return null;
}

const environmentFile = await loadLocalEnvironment();
const { chatHandler, healthHandler } = await import("./lib/chat-handler.mjs");

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function safeFilePath(pathname) {
  const relative =
    pathname === "/"
      ? "index.html"
      : decodeURIComponent(pathname).replace(/^\/+/, "");
  const filePath = resolve(root, normalize(relative));
  if (filePath !== root && !filePath.startsWith(root + sep)) return null;
  return filePath;
}

async function serveStatic(req, res, pathname) {
  const filePath = safeFilePath(pathname);
  if (!filePath) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("Not a file");
    const extension = extname(filePath).toLowerCase();
    const cacheControl =
      extension === ".glb" || filePath.includes(`${sep}vendor${sep}`)
        ? "public, max-age=31536000, immutable"
        : "no-cache";
    res.writeHead(200, {
      "Content-Type":
        mimeTypes[extension] || "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(filePath).pipe(res);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

const server = createServer(async (req, res) => {
  const requestUrl = new URL(req.url || "/", "http://127.0.0.1");
  if (requestUrl.pathname === "/api/chat") {
    await chatHandler(req, res);
    return;
  }
  if (requestUrl.pathname === "/api/health") {
    healthHandler(req, res);
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    res.end("Method not allowed");
    return;
  }
  await serveStatic(req, res, requestUrl.pathname);
});

const port = Number(process.env.PORT) || 8765;
const host = process.env.HOST || "127.0.0.1";
server.listen(port, host, () => {
  console.log(`枝枝网页版已启动：http://${host}:${port}/`);
  console.log(
    environmentFile
      ? `已读取 ${environmentFile} 中的 AI 配置。`
      : "未找到 .env.local；AI 接口会保持未配置状态。",
  );
});
