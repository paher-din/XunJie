$Protocol = $env:XUNJIE_URL_PROTOCOL
if ($Protocol -notin @('http', 'https')) { throw 'Invalid URL protocol' }
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$choice = (Get-ItemProperty "HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\$Protocol\UserChoice" -ErrorAction SilentlyContinue).ProgId
$paths = @('HKCU:\Software\Clients\StartMenuInternet', 'HKLM:\Software\Clients\StartMenuInternet', 'HKLM:\Software\WOW6432Node\Clients\StartMenuInternet')
$items = @()
foreach ($path in $paths) {
  foreach ($app in @(Get-ChildItem $path -ErrorAction SilentlyContinue)) {
    $capabilities = Join-Path $app.PSPath 'Capabilities\URLAssociations'
    $progId = (Get-ItemProperty $capabilities -ErrorAction SilentlyContinue).$Protocol
    if (!$progId) { continue }
    $command = (Get-ItemProperty (Join-Path $app.PSPath 'shell\open\command') -ErrorAction SilentlyContinue).'(default)'
    if ($command -match '^\s*"([^"]+\.exe)"' -or $command -match '^\s*(\S+\.exe)') {
      $exe = $Matches[1]
      if (Test-Path -LiteralPath $exe) {
        $name = (Get-ItemProperty (Join-Path $app.PSPath 'Capabilities') -ErrorAction SilentlyContinue).ApplicationName
        if (!$name -or $name.StartsWith('@')) { $name = $app.PSChildName }
        $items += [pscustomobject]@{ id = $exe; name = $name; default = ($progId -eq $choice) }
      }
    }
  }
}
$unique = @($items | Sort-Object -Property @{Expression='default';Descending=$true}, name | Group-Object id | ForEach-Object { $_.Group[0] })
ConvertTo-Json -InputObject $unique -Compress
