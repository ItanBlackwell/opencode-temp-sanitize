param([Parameter(Mandatory=$true)][string]$PackageRoot)
$ErrorActionPreference='Stop'
$base=Join-Path ([IO.Path]::GetTempPath()) ('sanitize-rune-smoke-'+[Guid]::NewGuid().ToString('N'))
$env:OPENCODE_CONFIG_DIR=Join-Path $base 'config'
$env:APPDATA=Join-Path $base 'appdata'
$profile=Join-Path $env:APPDATA 'rune-opencode.stable'
New-Item -ItemType Directory -Force -Path $profile|Out-Null
. (Join-Path $PackageRoot 'installer\Common.ps1')
. (Join-Path $PackageRoot 'installer\Rune.ps1')
try{
  Install-Payload $PackageRoot
  $target=Join-Path $env:OPENCODE_CONFIG_DIR 'plugins\opencode-temp-sanitize'
  $gui=Join-Path $profile 'plugins\temp-sanitize'
  if((Get-RuneProfile) -ne $profile){throw 'Stable profile detection failed'}
  Install-Rune $PackageRoot $profile
  $p=Assert-Identity $target
  if($p.tempSanitizeInterface -ne 'Rune' -or $p.exports.'./server' -ne './dist/native-server.mjs'){throw 'Native server export missing'}
  if(Test-Path -LiteralPath (Join-Path $target 'dist\server.mjs')){throw 'Duplicate legacy backend'}
  $pair=Get-Content -LiteralPath (Join-Path $target 'bridge-token.json') -Raw|ConvertFrom-Json
  $guiPair=(Get-Content -LiteralPath (Join-Path $gui 'bridge-token.js') -Raw) -replace '^module.exports = ',' ' -replace ';$',''
  if(($guiPair|ConvertFrom-Json).token -cne $pair.token -or $pair.token -cnotmatch '^[a-f0-9]{64}$'){throw 'Pair mismatch'}
  foreach($file in @(Get-RuneGuiFiles)){if(!(Test-Path -LiteralPath (Join-Path $gui $file))){throw "Missing $file"}}
  Install-Rune $PackageRoot $profile
  $pair2=Get-Content -LiteralPath (Join-Path $target 'bridge-token.json') -Raw|ConvertFrom-Json
  if($pair.token -eq $pair2.token){throw 'Pair token reused'}
  $foreign=Join-Path $gui 'unrelated.txt';[IO.File]::WriteAllText($foreign,'keep')
  $rejected=$false
  try{Install-Rune $PackageRoot $profile}catch{$rejected=$true}
  if(!$rejected -or !(Test-Path -LiteralPath $foreign)){throw 'Unknown file protection failed'}
  Remove-Item -LiteralPath $foreign
  Uninstall-Rune $profile
  if((Test-Path -LiteralPath $gui) -or (Test-Path -LiteralPath $target)){throw 'Native uninstall failed'}
  Write-Host 'Native migration, pairing, reinstall and uninstall smoke passed'
}finally{if(Test-Path -LiteralPath $base){Remove-Item -LiteralPath $base -Recurse -Force}}
