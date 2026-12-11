param(
  [int]$Port = 3100
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$pidFile = Join-Path $projectRoot ".state/service.pid"
$accessKeyFile = Join-Path $projectRoot ".state/plugin-access.key"

if (-not (Test-Path -LiteralPath $pidFile)) {
  throw "Service PID file not found. The service is probably not running."
}

$processId = [int](Get-Content -LiteralPath $pidFile -Raw)
$process = Get-Process -Id $processId -ErrorAction SilentlyContinue
if (-not $process) {
  throw "Service process $processId is not running."
}

Write-Output "Service process is running. PID=$processId"
if (-not (Test-Path -LiteralPath $accessKeyFile)) {
  throw "Plugin access key file not found."
}
$accessKey = (Get-Content -LiteralPath $accessKeyFile -Raw).Trim()
$response = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/status" -Headers @{ "x-plugin-key" = $accessKey } -TimeoutSec 10
$response | ConvertTo-Json -Depth 8
