# FS-45: started every night by the Windows scheduled task "ExtrusionOS nightly backup".
. (Join-Path $PSScriptRoot 'common.ps1')
$backupHome = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
try {
  $config = Import-BackupSettings $backupHome
  & $config.node (Join-Path $backupHome 'app\nightly.mjs') --config (Join-Path $backupHome 'config.json')
  exit $LASTEXITCODE
} catch {
  $logs = Join-Path $backupHome 'logs'
  New-Item -ItemType Directory -Force -Path $logs | Out-Null
  Add-Content -LiteralPath (Join-Path $logs 'start-errors.log') -Encoding UTF8 -Value ("{0}  {1}" -f (Get-Date -Format s), $_.Exception.Message)
  Write-Host $_.Exception.Message
  exit 1
}
