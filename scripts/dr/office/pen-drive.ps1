# FS-45: "Copy backup to pen drive" on the office computer's desktop. The owner runs it once a week.
. (Join-Path $PSScriptRoot 'common.ps1')
$backupHome = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$code = 1
try {
  Write-Host ''
  Write-Host 'Copy the ExtrusionOS backup to a pen drive' -ForegroundColor Cyan
  Write-Host ''
  # Pen drives, and external disks connected by USB.
  $usbDisks = @(Get-Disk | Where-Object { $_.BusType -eq 'USB' } | ForEach-Object { $_.Number })
  $drives = @(Get-Partition | Where-Object { $_.DriveLetter -and $usbDisks -contains $_.DiskNumber } | ForEach-Object { Get-Volume -Partition $_ })
  if ($drives.Count -eq 0) { throw 'No pen drive found. Plug it in, wait a few seconds and open this again.' }
  $choice = 0
  if ($drives.Count -gt 1) {
    for ($i = 0; $i -lt $drives.Count; $i++) { Write-Host ("  {0}. {1}:  {2}" -f ($i + 1), $drives[$i].DriveLetter, $drives[$i].FileSystemLabel) }
    $choice = [int] (Read-Host 'Type the number of the drive to use') - 1
    if ($choice -lt 0 -or $choice -ge $drives.Count) { throw 'That number is not in the list.' }
  }
  $drive = $drives[$choice]
  Write-Host ("Copying to {0}: {1} ..." -f $drive.DriveLetter, $drive.FileSystemLabel)
  $config = Import-BackupSettings $backupHome
  & $config.node (Join-Path $backupHome 'app\pen-drive.mjs') --config (Join-Path $backupHome 'config.json') --to ("{0}:\" -f $drive.DriveLetter)
  $code = $LASTEXITCODE
  if ($code -eq 0) { Write-Host 'Done.' -ForegroundColor Green } else { Write-Host 'The copy was not completed. Read the message above.' -ForegroundColor Red }
} catch { Write-Host $_.Exception.Message -ForegroundColor Red }
Write-Host ''
Read-Host 'Press Enter to close' | Out-Null
exit $code
