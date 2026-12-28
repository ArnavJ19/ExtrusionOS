# FS-45: sets up the nightly backup on an office Windows computer. Run it once, signed in as the Windows user that
# stays signed in on that computer:
#
#   powershell -ExecutionPolicy Bypass -File scripts\dr\office\setup.ps1
#
# It needs Node.js 20 or later, PostgreSQL 17 or later (client tools) and Google Drive for desktop, signed in to the
# company account. It asks for the database address and keys; nothing you type is shown or written to a log.
# Running it again changes the settings and keeps the existing backup key and backups.
param(
  [string] $BackupHome = (Join-Path $env:USERPROFILE 'ExtrusionOS-Backup'),
  [string] $GoogleDrive = '',
  [ValidatePattern('^([01]\d|2[0-3]):[0-5]\d$')] [string] $At = '22:00'
)
. (Join-Path $PSScriptRoot 'common.ps1')
$source = Split-Path -Parent $PSScriptRoot
$task = 'ExtrusionOS nightly backup'

function Read-Required([string] $Prompt) {
  do { $value = Read-Host -AsSecureString $Prompt } while ($value.Length -eq 0)
  $value
}

Write-Host 'ExtrusionOS office backup setup' -ForegroundColor Cyan

# 1. What this computer needs.
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
$node = if ($nodeCommand) { $nodeCommand.Source }
if (-not $node) { throw 'Install Node.js (the LTS version from nodejs.org), then run this again.' }
if ([int] ((& $node --version).TrimStart('v').Split('.')[0]) -lt 20) { throw 'Node.js 20 or later is needed.' }
$postgres = Find-PostgresTools
if (-not $postgres) { throw 'Install PostgreSQL 17 or later (the command line tools are enough), then run this again.' }
if (-not $GoogleDrive) {
  $GoogleDrive = Get-PSDrive -PSProvider FileSystem | ForEach-Object { Join-Path $_.Root 'My Drive' } | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($GoogleDrive) {
    $typed = Read-Host "Google Drive folder [$GoogleDrive]"
    if ($typed) { $GoogleDrive = $typed }
  } else { $GoogleDrive = Read-Host 'Google Drive folder on this computer (for example G:\My Drive)' }
}
if (-not (Test-Path -LiteralPath $GoogleDrive -PathType Container)) { throw "$GoogleDrive is not there. Install Google Drive for desktop and sign in to the company account first." }

# 2. The scripts get their own copy, so changing the project folder never breaks the backup.
$app = Join-Path $BackupHome 'app'
New-Item -ItemType Directory -Force -Path (Join-Path $app 'office') | Out-Null
foreach ($name in 'archive', 'lib', 'copies', 'backup-database', 'backup-storage', 'nightly', 'pen-drive') { Copy-Item -LiteralPath (Join-Path $source "$name.mjs") -Destination $app -Force }
foreach ($name in 'common', 'run-nightly', 'pen-drive') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot "$name.ps1") -Destination (Join-Path $app 'office') -Force }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Destination $app -Force
Write-Host 'Installing the file download tool ...'
Push-Location $app
try { & npm.cmd install --omit=dev --no-audit --no-fund --loglevel=error; if ($LASTEXITCODE -ne 0) { throw 'npm could not install the tool. Check the internet connection and run this again.' } } finally { Pop-Location }

# 3. Secrets.
$secretsFile = Join-Path $BackupHome 'secrets.json'
$existing = $null
if (Test-Path -LiteralPath $secretsFile) { $existing = Get-Content -LiteralPath $secretsFile -Raw -Encoding UTF8 | ConvertFrom-Json }
Write-Host ''
Write-Host 'From Supabase: Connect > Session pooler (port 5432), with the real password in the address.'
$database = Read-Required 'Database address'
Write-Host 'From Supabase: Project Settings > API.'
$supabaseUrl = (Read-Host 'Project URL (https://....supabase.co)').Trim().TrimEnd('/')
if ($supabaseUrl -notmatch '^https://[a-z0-9-]+\.supabase\.co$') { throw 'That is not a Supabase project URL.' }
$serviceKey = Read-Required 'Service role key'

if ($existing) { $backupKey = $existing.backupKey; Write-Host 'Keeping the backup key already on this computer.' }
else {
  $answer = Read-Host 'Do you already have an ExtrusionOS backup key? (y/N)'
  if ($answer -match '^[Yy]') { $backupKey = Protect-Secret (Read-Required 'Backup key') }
  else {
    $key = (& $node (Join-Path $app 'archive.mjs') keygen).Trim()
    Write-Host ''
    Write-Host 'YOUR BACKUP KEY. Without it no backup can ever be opened.' -ForegroundColor Yellow
    Write-Host ''
    Write-Host "    $key"
    Write-Host ''
    Write-Host 'Save it now in two places: a password manager, and on paper in the office safe.'
    Write-Host 'Do not keep it in Google Drive or on the pen drive.'
    do { $check = Read-Host 'Type the last 6 characters of the key to confirm it is saved' } while (-not $key.EndsWith($check.Trim()) -or $check.Trim().Length -ne 6)
    $backupKey = Protect-Secret (ConvertTo-SecureString -String $key -AsPlainText -Force)
    $key = $null; $check = $null
    Clear-Host
  }
}
[ordered] @{ database = (Protect-Secret $database); serviceKey = (Protect-Secret $serviceKey); backupKey = $backupKey } | ConvertTo-Json | Set-Content -LiteralPath $secretsFile -Encoding UTF8
[ordered] @{ home = $BackupHome; driveFolder = (Join-Path $GoogleDrive 'ExtrusionOS Backups'); supabaseUrl = $supabaseUrl; postgresBin = $postgres; node = $node } |
  ConvertTo-Json | Set-Content -LiteralPath (Join-Path $BackupHome 'config.json') -Encoding UTF8

# 4. Every night, and as soon as possible after a night when the computer was off.
$nightly = Join-Path $app 'office\run-nightly.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$nightly`""
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 20) -ExecutionTimeLimit (New-TimeSpan -Hours 4)
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Encrypted ExtrusionOS backup to this computer and Google Drive.' -Force | Out-Null

# 5. The owner's weekly shortcut.
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Copy backup to pen drive.lnk'))
$shortcut.TargetPath = 'powershell.exe'
$shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $app 'office\pen-drive.ps1')`""
$shortcut.WorkingDirectory = $BackupHome
$shortcut.Save()

# 6. The first backup, now.
Write-Host ''
Write-Host 'Running the first backup ...'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $nightly
if ($LASTEXITCODE -eq 0) {
  Write-Host "Ready. The backup runs every night at $At. Keep this computer on and this Windows user signed in (locking the screen is fine)." -ForegroundColor Green
  Write-Host 'Open drive.google.com once and check that the files arrived in "ExtrusionOS Backups".'
} else {
  Write-Host "The settings are saved, but the first backup had a problem. Read the lines above and $(Join-Path $BackupHome 'logs'), then run this setup again." -ForegroundColor Red
  exit 1
}
