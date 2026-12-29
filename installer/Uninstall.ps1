param([ValidateSet('Auto','Rune','Legacy')][string]$Interface='Auto',[ValidateSet('Auto','Stable','Dev','Beta','Debug')][string]$Channel='Auto')
. (Join-Path $PSScriptRoot 'Common.ps1')
$runeScript=Join-Path $PSScriptRoot 'Rune.ps1'
if(!(Test-Path -LiteralPath $runeScript)){try{Uninstall-Payload;exit 0}catch{Write-Host $_ -ForegroundColor Red;exit 1}}
. $runeScript
try{
  $profile=if($Interface -ne 'Legacy'){Get-RuneProfile $Channel}
  $target=Join-Path (Get-RuneRoot) 'plugins\opencode-temp-sanitize'
  if($Interface -eq 'Rune' -or $Interface -eq 'Auto' -and $profile -and (Test-Path -LiteralPath (Join-Path $profile 'plugins\temp-sanitize'))){Uninstall-Rune $profile}
  elseif((Test-Path -LiteralPath $target) -and (Assert-Identity $target).tempSanitizeInterface -eq 'Rune'){throw 'Specify the installed Rune profile.'}
  else{Uninstall-Payload}
}catch{Write-Host $_ -ForegroundColor Red;exit 1}
