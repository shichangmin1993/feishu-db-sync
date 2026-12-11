$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$pidFile = Join-Path $projectRoot ".state/service.pid"

if (-not (Test-Path -LiteralPath $pidFile)) {
  Write-Output "No service PID file found."
  exit 0
}

$processId = [int](Get-Content -LiteralPath $pidFile -Raw)
$process = Get-Process -Id $processId -ErrorAction SilentlyContinue
if ($process) {
  $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$processId"
  if (
    $processInfo.CommandLine -notmatch "src[/\\]cli\.js" -or
    $processInfo.CommandLine -notmatch "\bwatch\b"
  ) {
    throw "PID $processId does not belong to the feishu-db-sync watch service. Refusing to stop it."
  }
  Stop-Process -Id $processId
  $process.WaitForExit(10000) | Out-Null
  Write-Output "Service stopped. PID=$processId"
} else {
  Write-Output "Service process was already stopped. PID=$processId"
}

Remove-Item -LiteralPath $pidFile -Force
