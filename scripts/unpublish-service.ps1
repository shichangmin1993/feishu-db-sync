$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$tunnelPidFile = Join-Path $projectRoot ".state/tunnel.pid"
$publicUrlFile = Join-Path $projectRoot ".state/public-url.txt"

if (-not (Test-Path -LiteralPath $tunnelPidFile)) {
  Write-Output "No public tunnel PID file found."
  exit 0
}

$processId = [int](Get-Content -LiteralPath $tunnelPidFile -Raw)
$process = Get-Process -Id $processId -ErrorAction SilentlyContinue
if ($process) {
  $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$processId"
  if ($processInfo.CommandLine -notmatch "cloudflared") {
    throw "PID $processId does not belong to cloudflared. Refusing to stop it."
  }
  Stop-Process -Id $processId
  $process.WaitForExit(10000) | Out-Null
  Write-Output "Public tunnel stopped. PID=$processId"
} else {
  Write-Output "Public tunnel was already stopped. PID=$processId"
}

Remove-Item -LiteralPath $tunnelPidFile -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $publicUrlFile -Force -ErrorAction SilentlyContinue
