# Opens one Word file in Word, fills the contents page, writes a PDF copy for checking, then saves it.
param([string]$File, [string]$Check)
$ErrorActionPreference = "Stop"
$word = New-Object -ComObject Word.Application
try {
  $word.Visible = $false; $word.DisplayAlerts = 0
  $doc = $word.Documents.Open($File, $false, $false)
  $doc.Repaginate(); $doc.TablesOfContents.Item(1).Update(); $doc.Repaginate(); $doc.TablesOfContents.Item(1).UpdatePageNumbers()
  $pages = $doc.ComputeStatistics(2)
  $doc.ExportAsFixedFormat($Check, 17)
  $doc.Save(); $doc.Close($false)
  Write-Output "$pages pages: $File"
} finally { $word.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word) }
