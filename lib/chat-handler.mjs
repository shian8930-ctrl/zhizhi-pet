import {
  buildProviderMessages,
  getProviders,
  getProviderStatus,
  normalizeProviderError,
  streamProviderCompletion,
} from "./ai.mjs";

const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map();

function writeJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function startSse(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    "X-Content-Type-Options": "nosniff",
  });
  res.flushHeaders?.();
}

function sendEvent(res, event, payload) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 32_768) {
      const error = new Error("请求内容过长");
      error.statusCode = 413;
      throw error;
    }
  }
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error("请求格式不正确");
    error.statusCode = 400;
    throw error;
  }
}

function clientAddress(req) {
  const forwarded = String(req.headers?.["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  return (
    forwarded ||
    req.socket?.remoteAddress ||
    req.connection?.remoteAddress ||
    "unknown"
  );
}

function takeRateLimit(address) {
  const limit = Math.max(
    3,
    Math.min(Number(process.env.RATE_LIMIT_PER_MINUTE) || 20, 200),
  );
  const now = Date.now();
  const current = rateBuckets.get(address);
  if (!current || now - current.startedAt >= RATE_WINDOW_MS) {
    rateBuckets.set(address, { startedAt: now, count: 1 });
    return { allowed: true, limit, remaining: limit - 1 };
  }
  if (current.count >= limit) {
    return { allowed: false, limit, remaining: 0 };
  }
  current.count += 1;
  return { allowed: true, limit, remaining: limit - current.count };
}

function cleanupRateBuckets() {
  if (rateBuckets.size < 500) return;
  const cutoff = Date.now() - RATE_WINDOW_MS * 2;
  for (const [key, value] of rateBuckets) {
    if (value.startedAt < cutoff) rateBuckets.delete(key);
  }
}

export function healthHandler(_req, res) {
  writeJson(res, 200, getProviderStatus());
}

export async function chatHandler(req, res) {
  if (req.method !== "POST") {
    writeJson(res, 405, { error: "只支持 POST 请求" });
    return;
  }

  cleanupRateBuckets();
  const rate = takeRateLimit(clientAddress(req));
  if (!rate.allowed) {
    res.setHeader?.("Retry-After", "60");
    writeJson(res, 429, {
      error: "消息发送得太快啦，请一分钟后再试",
      rateLimit: rate.limit,
    });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    writeJson(res, error.statusCode || 400, { error: error.message });
    return;
  }

  const mode = body.mode === "translate" ? "translate" : "chat";
  const text = String(body.text || "").trim();
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (mode === "translate" && (!text || text.length > 1200)) {
    writeJson(res, 400, { error: "请输入 1 到 1200 个字符的翻译内容" });
    return;
  }
  if (
    mode === "chat" &&
    (messages.length === 0 ||
      messages.some(
        (message) =>
          !message ||
          typeof message.content !== "string" ||
          message.content.length > 4000,
      ))
  ) {
    writeJson(res, 400, { error: "聊天内容为空或过长" });
    return;
  }

  const providers = getProviders().filter((provider) => provider.configured);
  if (providers.length === 0) {
    writeJson(res, 503, {
      error: "AI 服务尚未配置，请在服务端设置 ARK 或 DeepSeek 环境变量",
    });
    return;
  }

  const providerMessages = buildProviderMessages({
    mode,
    messages,
    taskContext: body.taskContext,
    targetLanguage: body.targetLanguage || "英语",
    text,
  });

  startSse(res);
  let clientClosed = false;
  req.on?.("close", () => {
    clientClosed = true;
  });

  for (let index = 0; index < providers.length; index += 1) {
    const provider = providers[index];
    if (clientClosed) break;

    sendEvent(res, "provider", {
      name: provider.name,
      label: provider.label,
      fallback: index > 0,
      attempt: index + 1,
    });

    const controller = new AbortController();
    const timeoutMs = Math.max(
      10_000,
      Math.min(Number(process.env.AI_REQUEST_TIMEOUT_MS) || 45_000, 90_000),
    );
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let output = "";

    try {
      output = await streamProviderCompletion({
        provider,
        providerMessages,
        signal: controller.signal,
        onDelta: (content) => {
          if (clientClosed) return;
          output += content;
          sendEvent(res, "delta", { content });
        },
      });
      clearTimeout(timeout);
      if (!clientClosed) {
        sendEvent(res, "done", {
          provider: provider.name,
          label: provider.label,
          characters: output.length,
        });
      }
      res.end();
      return;
    } catch (error) {
      clearTimeout(timeout);
      const safeMessage = normalizeProviderError(error);
      const canFallback = !output && index + 1 < providers.length;
      sendEvent(res, "provider_error", {
        provider: provider.name,
        message: safeMessage,
        fallback: canFallback,
      });
      if (!canFallback) {
        if (!clientClosed) {
          sendEvent(res, "error", {
            message: "枝枝的大脑暂时连不上，请稍后再试",
            detail: safeMessage,
          });
        }
        res.end();
        return;
      }
    }
  }

  if (!res.writableEnded && !clientClosed) {
    sendEvent(res, "error", { message: "AI 服务暂时不可用" });
    res.end();
  }
}
