param([switch]$ValidateBeforeStart)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$stateDirectory = Join-Path $projectRoot ".state"
$pidFile = Join-Path $stateDirectory "service.pid"
$stdoutLog = Join-Path $stateDirectory "service.stdout.log"
$stderrLog = Join-Path $stateDirectory "service.stderr.log"
$accessKeyFile = Join-Path $stateDirectory "plugin-access.key"

Set-Location $projectRoot

if (-not (Test-Path -LiteralPath "node_modules")) {
  throw "Dependencies are not installed. Run: npm install"
}
if (-not (Test-Path -LiteralPath "plugin/node_modules")) {
  Write-Output "Installing plugin dependencies..."
  & npm --prefix plugin install
  if ($LASTEXITCODE -ne 0) {
    throw "Plugin dependency installation failed."
  }
}
Write-Output "Building Feishu Base plugin..."
& npm --prefix plugin run build
if ($LASTEXITCODE -ne 0) {
  throw "Plugin build failed."
}

New-Item -ItemType Directory -Path $stateDirectory -Force | Out-Null

if (Test-Path -LiteralPath $pidFile) {
  $existingPid = [int](Get-Content -LiteralPath $pidFile -Raw)
  $existingProcess = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
  $existingInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$existingPid" -ErrorAction SilentlyContinue
  if (
    $existingProcess -and
    $existingInfo.CommandLine -match "src[/\\]cli\.js" -and
    $existingInfo.CommandLine -match "\bwatch\b"
  ) {
    Write-Output "Service is already running. PID=$existingPid"
    exit 0
  }
}

if ($ValidateBeforeStart) {
  Write-Output "Validating saved plugin settings..."
  & node src/cli.js validate
  if ($LASTEXITCODE -ne 0) {
    throw "Validation failed. Service was not started."
  }
}

$process = Start-Process `
  -FilePath "node" `
  -ArgumentList @("src/cli.js", "watch") `
  -WorkingDirectory $projectRoot `
  -WindowStyle Hidden `
  -RedirectStandardOutput $stdoutLog `
  -RedirectStandardError $stderrLog `
  -PassThru

$process.Id | Set-Content -LiteralPath $pidFile
Start-Sleep -Seconds 2

if ($process.HasExited) {
  $errorOutput = if (Test-Path -LiteralPath $stderrLog) {
    Get-Content -LiteralPath $stderrLog -Raw
  } else {
    "No error log was produced."
  }
  throw "Service exited during startup.`n$errorOutput"
}

Write-Output "Service started. PID=$($process.Id)"
if (Test-Path -LiteralPath $accessKeyFile) {
  $accessKey = (Get-Content -LiteralPath $accessKeyFile -Raw).Trim()
  Write-Output "Plugin: http://127.0.0.1:3100/plugin/?key=$accessKey"
} else {
  Write-Output "Plugin: http://127.0.0.1:3100/plugin/"
}
Write-Output "Status: http://127.0.0.1:3100/api/status"
Write-Output "Logs: $stateDirectory"
