# 枝枝 · 3D AI 桌宠网页版

这是一个可公开分享、可安装为独立窗口的 3D AI 桌宠。人物模型与页面资源都保存在项目目录内，AI 密钥只由服务端读取。

## 已实现

- 原始 `chibi-bunny-girl` GLB 模型，模型文件未修改
- 火山方舟豆包主模型
- 豆包额度、限流或超时后自动切换 DeepSeek
- AI 流式聊天
- AI 多语言翻译
- Open-Meteo 实时天气
- Edge/Chrome 语音输入
- 本地待办和聊天记录
- AI 不可用时保留 3D、待办和本地陪伴
- 每 IP 每分钟消息限制
- PWA 安装和离线应用外壳

## 本地启动

Node.js 20 以上版本：

```powershell
cd "C:\Users\1234\Documents\ChatGPT\桌宠枝枝"
node server.mjs
```

打开 `http://127.0.0.1:8765/`。也可以双击 `启动枝枝.cmd`。

## 配置 AI

密钥文件是 `.env.local`，该文件已被 `.gitignore` 排除，不会进入 Git 或浏览器。

最方便的方法是双击项目根目录的 `配置AI.cmd`，按提示输入：

- 火山方舟 API Key
- 豆包模型 ID或推理接入点 ID
- DeepSeek API Key
- 主模型（直接回车为 `ark`）

向导不会显示或输出密钥，保存后会直接启动网页。也可以手动填写 `.env.local`。

填写：

```env
AI_PRIMARY=ark
ARK_API_KEY=火山方舟 API Key
ARK_MODEL=豆包模型或推理接入点 ID
ARK_BASE_URL=https://ark.cn-beijing.volces.com/api/v3

DEEPSEEK_API_KEY=DeepSeek API Key
DEEPSEEK_MODEL=deepseek-chat
DEEPSEEK_BASE_URL=https://api.deepseek.com
```

不要把真实密钥提交到 Git、发进聊天或写进 `index.html`。

如果希望 DeepSeek 为主模型：

```env
AI_PRIMARY=deepseek
```

另一家已配置的模型会自动成为备用。

## 测试

```powershell
node scripts/api-check.mjs
node scripts/display-check.mjs
```

第一项检查主模型、DeepSeek 自动切换、SSE 流式回复和参数校验。  
第二项检查原始 3D 模型、桌面/手机布局、AI 回复、聊天、待办和外部资源。

## 部署到 Vercel

1. 将整个目录导入 Vercel，或在项目目录运行 `npx vercel`。
2. 在 Vercel 项目的 Environment Variables 中填写 `.env.example` 里的变量。
3. 选择 Production 环境并重新部署。
4. 部署完成后访问 `/api/health`，确认两个模型都被识别。
5. 分享 Vercel 生成的 HTTPS 地址。

必须部署为带 `api/` 函数的项目。只把 `index.html` 上传到普通静态空间时，聊天接口不会存在。

## 目录

```text
index.html              完整页面、UI 和浏览器逻辑
assets/pet-model.glb    原始 3D 模型
vendor/                 本地 Three.js
server.mjs              本地 Node 服务
lib/ai.mjs              AI 请求、SSE 和主备切换
lib/chat-handler.mjs    聊天接口、限流和参数校验
api/                     Vercel Serverless Functions
scripts/launch.ps1      本地启动器
```

## 用量保护

`.env.local` 可调整：

```env
AI_MAX_OUTPUT_TOKENS=500
AI_REQUEST_TIMEOUT_MS=45000
RATE_LIMIT_PER_MINUTE=20
```

火山方舟建议继续开启「安心体验模式」，免费额度接近耗尽时停止服务，避免意外扣费。DeepSeek 控制台也应设置消费上限。
