param([string]$PackageRoot,[ValidateSet('Auto','Rune','Legacy')][string]$Interface='Auto',[ValidateSet('Auto','Stable','Dev','Beta','Debug')][string]$Channel='Auto')
. (Join-Path $PSScriptRoot 'Common.ps1')
$runeScript=Join-Path $PSScriptRoot 'Rune.ps1'
if(!(Test-Path -LiteralPath $runeScript)){try{Install-Payload $PackageRoot;exit 0}catch{Write-Host $_ -ForegroundColor Red;exit 1}}
. $runeScript
try {
  $profile=if($Interface -ne 'Legacy'){Get-RuneProfile $Channel}
  if($Interface -eq 'Rune' -or $profile){Install-Rune $PackageRoot $profile}
  else{
    $target=Join-Path (Get-Root) 'plugins\opencode-temp-sanitize'
    if((Test-Path -LiteralPath $target) -and (Assert-Identity $target).tempSanitizeInterface -eq 'Rune'){throw 'Uninstall the native Rune installation first.'}
    Install-Payload $PackageRoot
  }
} catch { Write-Host $_ -ForegroundColor Red; exit 1 }
