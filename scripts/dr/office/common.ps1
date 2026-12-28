# FS-45: shared by the office backup scripts. Windows PowerShell 5.1; plain ASCII on purpose.
# Secrets are kept in secrets.json, protected by Windows for the user who ran setup.ps1: another user, or the same
# file on another computer, cannot read them.
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

function Protect-Secret([Security.SecureString] $Value) { ConvertFrom-SecureString -SecureString $Value }

function Read-Secret([string] $Protected) {
  $secure = ConvertTo-SecureString -String $Protected
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

# The newest PostgreSQL client tools of version 17 or later.
function Find-PostgresTools {
  $found = Get-ChildItem -Path (Join-Path $env:ProgramFiles 'PostgreSQL') -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^\d+$' -and [int] $_.Name -ge 17 -and (Test-Path (Join-Path $_.FullName 'bin\pg_dump.exe')) } |
    Sort-Object { [int] $_.Name } -Descending | Select-Object -First 1
  if ($found) { Join-Path $found.FullName 'bin' }
}

# Puts the saved settings into this process only, for the Node scripts it starts.
function Import-BackupSettings([string] $BackupHome) {
  $config = Get-Content -LiteralPath (Join-Path $BackupHome 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $saved = Get-Content -LiteralPath (Join-Path $BackupHome 'secrets.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $env:SUPABASE_DB_URL = Read-Secret $saved.database
  $env:SUPABASE_SERVICE_ROLE_KEY = Read-Secret $saved.serviceKey
  $env:DR_BACKUP_KEY = Read-Secret $saved.backupKey
  $env:NEXT_PUBLIC_SUPABASE_URL = $config.supabaseUrl
  $env:EOS_PSQL = Join-Path $config.postgresBin 'psql.exe'
  $env:EOS_PG_DUMP = Join-Path $config.postgresBin 'pg_dump.exe'
  $config
}
