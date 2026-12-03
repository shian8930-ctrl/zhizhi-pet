$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$projectRoot = Split-Path -Parent $PSScriptRoot
$environmentPath = Join-Path $projectRoot ".env.local"
$existing = @{}
if (Test-Path -LiteralPath $environmentPath) {
  foreach ($line in Get-Content -LiteralPath $environmentPath) {
    if ($line -match "^\s*([^#=]+)=(.*)$") {
      $existing[$matches[1].Trim()] = $matches[2].Trim()
    }
  }
}

$form = New-Object System.Windows.Forms.Form
$form.Text = "枝枝 AI 配置"
$form.ClientSize = New-Object System.Drawing.Size(620, 430)
$form.StartPosition = "CenterScreen"
$form.TopMost = $true
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.FormBorderStyle = "FixedDialog"
$form.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$form.BackColor = [System.Drawing.Color]::FromArgb(255, 250, 240)

function Add-Label([string]$Text, [int]$X, [int]$Y, [int]$Width = 560) {
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $Text
  $label.Location = New-Object System.Drawing.Point($X, $Y)
  $label.Size = New-Object System.Drawing.Size($Width, 20)
  $label.ForeColor = [System.Drawing.Color]::FromArgb(63, 70, 59)
  $form.Controls.Add($label)
}

function Add-TextBox([string]$Value, [int]$Y, [bool]$Secret = $false) {
  $box = New-Object System.Windows.Forms.TextBox
  $box.Text = $Value
  $box.Location = New-Object System.Drawing.Point(24, $Y)
  $box.Size = New-Object System.Drawing.Size(572, 28)
  $box.UseSystemPasswordChar = $Secret
  $form.Controls.Add($box)
  return $box
}

Add-Label "火山方舟 API Key（只粘贴 ark- 开头的密钥，不要粘贴整段 curl）" 24 18
$arkKeyBox = Add-TextBox $existing["ARK_API_KEY"] 43 $true

Add-Label "豆包模型 ID" 24 86
$arkModelDefault = if ($existing["ARK_MODEL"]) { $existing["ARK_MODEL"] } else { "doubao-seed-character-260628" }
$arkModelBox = Add-TextBox $arkModelDefault 111

Add-Label "DeepSeek API Key（可选，只粘贴 sk- 开头的密钥）" 24 154
$deepseekKeyBox = Add-TextBox $existing["DEEPSEEK_API_KEY"] 179 $true

Add-Label "主模型" 24 222
$primaryBox = New-Object System.Windows.Forms.ComboBox
$primaryBox.Location = New-Object System.Drawing.Point(24, 247)
$primaryBox.Size = New-Object System.Drawing.Size(180, 28)
$primaryBox.DropDownStyle = "DropDownList"
[void]$primaryBox.Items.Add("火山方舟豆包")
[void]$primaryBox.Items.Add("DeepSeek")
$primaryBox.SelectedIndex = if ($existing["AI_PRIMARY"] -eq "deepseek") { 1 } else { 0 }
$form.Controls.Add($primaryBox)

$helpLabel = New-Object System.Windows.Forms.Label
$helpLabel.Text = "密钥只会写入本机 .env.local，不会上传到网页或聊天。`r`n保存后会启动服务并打开浏览器。"
$helpLabel.Location = New-Object System.Drawing.Point(24, 292)
$helpLabel.Size = New-Object System.Drawing.Size(572, 44)
$helpLabel.ForeColor = [System.Drawing.Color]::FromArgb(105, 115, 102)
$form.Controls.Add($helpLabel)

$statusLabel = New-Object System.Windows.Forms.Label
$statusLabel.Text = ""
$statusLabel.Location = New-Object System.Drawing.Point(24, 346)
$statusLabel.Size = New-Object System.Drawing.Size(360, 40)
$statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(173, 75, 65)
$form.Controls.Add($statusLabel)

$saveButton = New-Object System.Windows.Forms.Button
$saveButton.Text = "保存并启动"
$saveButton.Location = New-Object System.Drawing.Point(466, 354)
$saveButton.Size = New-Object System.Drawing.Size(130, 38)
$saveButton.BackColor = [System.Drawing.Color]::FromArgb(139, 184, 120)
$saveButton.ForeColor = [System.Drawing.Color]::White
$saveButton.FlatStyle = "Flat"
$saveButton.FlatAppearance.BorderSize = 0
$form.Controls.Add($saveButton)
$form.AcceptButton = $saveButton

$script:saved = $false
$saveButton.Add_Click({
  try {
    $arkKey = $arkKeyBox.Text.Trim()
    $arkModel = $arkModelBox.Text.Trim()
    $deepseekKey = $deepseekKeyBox.Text.Trim()
    $primary = if ($primaryBox.SelectedIndex -eq 1) { "deepseek" } else { "ark" }

    if ($arkKey -match "curl|Authorization|Bearer|\s") {
      throw "火山方舟输入框里包含了整段请求。这里只粘贴 ark- 开头的 Key。"
    }
    if ($arkKey -and -not $arkKey.StartsWith("ark-")) {
      throw "火山方舟 API Key 应以 ark- 开头。"
    }
    if ($arkModel -match '[\s"'']') {
      throw "模型 ID 不应包含空格或引号。"
    }
    if ($deepseekKey -match "curl|Authorization|Bearer|\s") {
      throw "DeepSeek 输入框里包含多余内容，只粘贴 sk- 开头的 Key。"
    }
    if ($deepseekKey -and -not $deepseekKey.StartsWith("sk-")) {
      throw "DeepSeek API Key 应以 sk- 开头。"
    }

    $arkReady = [bool]$arkKey -and [bool]$arkModel
    $deepseekReady = [bool]$deepseekKey
    if (-not $arkReady -and -not $deepseekReady) {
      throw "至少需要完整填写一个模型。"
    }

    $lines = @(
      "AI_PRIMARY=$primary",
      "ARK_API_KEY=$arkKey",
      "ARK_MODEL=$arkModel",
      "ARK_BASE_URL=https://ark.cn-beijing.volces.com/api/v3",
      "",
      "DEEPSEEK_API_KEY=$deepseekKey",
      "DEEPSEEK_MODEL=deepseek-chat",
      "DEEPSEEK_BASE_URL=https://api.deepseek.com",
      "",
      "AI_MAX_OUTPUT_TOKENS=500",
      "AI_REQUEST_TIMEOUT_MS=45000",
      "RATE_LIMIT_PER_MINUTE=20",
      "PORT=8765"
    )
    Set-Content -LiteralPath $environmentPath -Value $lines -Encoding utf8
    $script:saved = $true
    $form.Close()
  } catch {
    $statusLabel.Text = $_.Exception.Message
  }
})

[void]$form.ShowDialog()
if ($script:saved) {
  & (Join-Path $PSScriptRoot "launch.ps1")
}
