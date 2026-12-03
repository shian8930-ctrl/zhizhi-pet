$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$environmentPath = Join-Path $projectRoot ".env.local"

function Read-SecretValue([string]$Prompt) {
  $secure = Read-Host $Prompt -AsSecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  }
}

$existing = @{}
if (Test-Path -LiteralPath $environmentPath) {
  foreach ($line in Get-Content -LiteralPath $environmentPath) {
    if ($line -match "^\s*([^#=]+)=(.*)$") {
      $existing[$matches[1].Trim()] = $matches[2].Trim()
    }
  }
}

function Keep-Or-New([string]$NewValue, [string]$OldValue, [string]$DefaultValue = "") {
  if ($NewValue) { return $NewValue }
  if ($OldValue) { return $OldValue }
  return $DefaultValue
}

Write-Host "枝枝 AI 配置向导" -ForegroundColor Green
Write-Host "密钥输入不会显示在屏幕上。直接回车会保留已有配置。"

$arkKey = Read-SecretValue "火山方舟 API Key"
$arkModel = Read-Host "豆包模型 ID 或推理接入点 ID"
$deepseekKey = Read-SecretValue "DeepSeek API Key"
$primary = Read-Host "主模型：ark 或 deepseek（直接回车使用 ark）"

$arkKey = Keep-Or-New $arkKey $existing["ARK_API_KEY"]
$arkModel = Keep-Or-New $arkModel $existing["ARK_MODEL"]
$deepseekKey = Keep-Or-New $deepseekKey $existing["DEEPSEEK_API_KEY"]
$primary = (Keep-Or-New $primary $existing["AI_PRIMARY"] "ark").ToLower()
if ($primary -notin @("ark", "deepseek")) { $primary = "ark" }
$deepseekModel = Keep-Or-New "" $existing["DEEPSEEK_MODEL"] "deepseek-chat"

$lines = @(
  "AI_PRIMARY=$primary",
  "ARK_API_KEY=$arkKey",
  "ARK_MODEL=$arkModel",
  "ARK_BASE_URL=https://ark.cn-beijing.volces.com/api/v3",
  "",
  "DEEPSEEK_API_KEY=$deepseekKey",
  "DEEPSEEK_MODEL=$deepseekModel",
  "DEEPSEEK_BASE_URL=https://api.deepseek.com",
  "",
  "AI_MAX_OUTPUT_TOKENS=500",
  "AI_REQUEST_TIMEOUT_MS=45000",
  "RATE_LIMIT_PER_MINUTE=20",
  "PORT=8765"
)

Set-Content -LiteralPath $environmentPath -Value $lines -Encoding utf8
Write-Host "配置已保存到 .env.local。" -ForegroundColor Green

$arkReady = [bool]$arkKey -and [bool]$arkModel
$deepseekReady = [bool]$deepseekKey
if (-not $arkReady -and -not $deepseekReady) {
  throw "两个模型都没有完整配置，请重新运行本向导。"
}
if (-not $arkReady) {
  Write-Host "提示：火山方舟密钥或模型 ID 不完整，将只使用 DeepSeek。" -ForegroundColor Yellow
}
if (-not $deepseekReady) {
  Write-Host "提示：DeepSeek 未配置，将没有备用模型。" -ForegroundColor Yellow
}

& (Join-Path $PSScriptRoot "launch.ps1")
