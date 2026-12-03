$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$port = 8765
$address = "http://127.0.0.1:$port/"

Set-Location -LiteralPath $projectRoot

$listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if (-not $listener) {
  $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCommand) {
    throw "没有找到 Node.js，请让 Codex 继续配置内置启动器。"
  }

  $server = Start-Process `
    -FilePath $nodeCommand.Source `
    -ArgumentList "server.mjs" `
    -WorkingDirectory $projectRoot `
    -WindowStyle Hidden `
    -PassThru

  $ready = $false
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    Start-Sleep -Milliseconds 250
    try {
      $response = Invoke-WebRequest -Uri $address -UseBasicParsing -TimeoutSec 2
      if ($response.StatusCode -eq 200) {
        $ready = $true
        break
      }
    } catch {
      # 服务仍在启动。
    }
  }

  if (-not $ready) {
    Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
    throw "桌宠本地服务没有正常启动。"
  }
}

Start-Process $address
