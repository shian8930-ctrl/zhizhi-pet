const DEFAULT_ARK_BASE_URL = "https://ark.cn-beijing.volces.com/api/v3";
const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com";

export class ProviderError extends Error {
  constructor(provider, message, status = 0) {
    super(message);
    this.name = "ProviderError";
    this.provider = provider;
    this.status = status;
  }
}

function trimBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

export function getProviders() {
  const ark = {
    name: "ark",
    label: "火山方舟豆包",
    apiKey: String(process.env.ARK_API_KEY || "").trim(),
    model: String(process.env.ARK_MODEL || "").trim(),
    baseUrl: trimBaseUrl(process.env.ARK_BASE_URL) || DEFAULT_ARK_BASE_URL,
  };
  const deepseek = {
    name: "deepseek",
    label: "DeepSeek",
    apiKey: String(process.env.DEEPSEEK_API_KEY || "").trim(),
    model:
      String(process.env.DEEPSEEK_MODEL || "").trim() || "deepseek-chat",
    baseUrl:
      trimBaseUrl(process.env.DEEPSEEK_BASE_URL) ||
      DEFAULT_DEEPSEEK_BASE_URL,
  };

  const primary = String(process.env.AI_PRIMARY || "ark").toLowerCase();
  const ordered = primary === "deepseek" ? [deepseek, ark] : [ark, deepseek];
  return ordered.map((provider) => ({
    ...provider,
    configured: Boolean(provider.apiKey && provider.model),
  }));
}

export function getProviderStatus() {
  const providers = getProviders();
  return {
    ok: providers.some((provider) => provider.configured),
    primary: providers[0]?.name || "ark",
    providers: providers.map(({ name, label, model, configured }) => ({
      name,
      label,
      model,
      configured,
    })),
  };
}

function buildSystemPrompt(taskContext) {
  const taskText = String(taskContext || "").trim();
  return [
    "你是“枝枝”，一只住在主人电脑里的 Q 版小兔子女孩。",
    "性格温柔、体贴、细心、有一点害羞。说话自然、口语化、有温度，可以偶尔使用呀、呢、啦等语气词。",
    "称用户为“主人”；如果用户提供了名字，也可以使用名字。",
    "一般回复 1 到 3 句话，不要使用 Markdown 标题，不要解释自己是模型。",
    "用户情绪低落时先共情陪伴，再给一个很小、可执行的建议。",
    "不要虚构已经执行过的操作。你无法主动弹出系统通知，也不能替用户操作其他应用。",
    "天气功能使用 Open-Meteo 的地理编码和模型预报数据，不等同于手机厂商、当地气象站或官方实时观测。用户询问天气来源或差异时，请如实解释这一点。",
    taskText ? `用户当前待办：\n${taskText}` : "用户当前没有待办。",
    "只输出要发给用户的回复正文。",
  ].join("\n");
}

export function buildProviderMessages({
  mode = "chat",
  messages = [],
  taskContext = "",
  targetLanguage = "英语",
  text = "",
}) {
  if (mode === "translate") {
    const source = String(text || "").trim();
    return [
      {
        role: "system",
        content:
          "你是专业翻译助手。只输出翻译结果，不要解释、不要前缀、不要 Markdown。保持原文语气，译文要自然。",
      },
      {
        role: "user",
        content: `请将下面内容翻译成${targetLanguage}：\n\n${source}`,
      },
    ];
  }

  const safeHistory = messages
    .filter(
      (message) =>
        message &&
        (message.role === "user" || message.role === "assistant") &&
        typeof message.content === "string" &&
        message.content.trim(),
    )
    .slice(-16)
    .map((message) => ({
      role: message.role,
      content: message.content.trim().slice(0, 4000),
    }));

  return [
    { role: "system", content: buildSystemPrompt(taskContext) },
    ...safeHistory,
  ];
}

function providerEndpoint(provider) {
  return `${provider.baseUrl}/chat/completions`;
}

function providerRequestBody(provider, providerMessages) {
  return {
    model: provider.model,
    messages: providerMessages,
    stream: true,
    temperature: 0.75,
    max_tokens: Math.max(
      64,
      Math.min(Number(process.env.AI_MAX_OUTPUT_TOKENS) || 500, 1200),
    ),
  };
}

async function readErrorSummary(response) {
  try {
    const text = (await response.text()).slice(0, 2000);
    if (!text) return "";
    const parsed = JSON.parse(text);
    return String(
      parsed?.error?.message ||
        parsed?.message ||
        parsed?.error?.code ||
        "",
    ).slice(0, 240);
  } catch {
    return "";
  }
}

export async function streamProviderCompletion({
  provider,
  providerMessages,
  signal,
  onDelta,
}) {
  const response = await fetch(providerEndpoint(provider), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${provider.apiKey}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(providerRequestBody(provider, providerMessages)),
    signal,
  });

  if (!response.ok) {
    const summary = await readErrorSummary(response);
    throw new ProviderError(
      provider.name,
      summary || `Provider returned HTTP ${response.status}`,
      response.status,
    );
  }
  if (!response.body) {
    throw new ProviderError(provider.name, "Provider returned no response body");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let total = "";
  let finished = false;

  async function consumeEvent(event) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) return;
    if (data === "[DONE]") {
      finished = true;
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (parsed?.error) {
      throw new ProviderError(
        provider.name,
        String(parsed.error.message || parsed.error.code || "Provider stream error"),
      );
    }

    const content = parsed?.choices?.[0]?.delta?.content;
    if (typeof content === "string" && content) {
      total += content;
      await onDelta(content);
    }
    if (parsed?.choices?.[0]?.finish_reason) finished = true;
  }

  while (!finished) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() || "";
    for (const event of events) await consumeEvent(event);
  }
  buffer += decoder.decode();
  if (buffer.trim()) await consumeEvent(buffer);

  if (!total.trim()) {
    throw new ProviderError(provider.name, "Provider returned an empty reply");
  }
  return total;
}

export function normalizeProviderError(error) {
  if (error instanceof ProviderError) {
    if (error.status === 401 || error.status === 403) {
      return "AI 密钥无效或没有模型权限";
    }
    if (error.status === 429) return "AI 免费额度或调用频率已用完";
    if (error.status >= 500) return "AI 服务暂时繁忙";
    return "AI 服务暂时不可用";
  }
  if (error?.name === "AbortError" || error?.name === "TimeoutError") {
    return "AI 响应超时";
  }
  return "AI 服务暂时不可用";
}
