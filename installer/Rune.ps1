# Native Rune 1.21 installation. Use the same server plugin directory as legacy
# to prevent two cleanup managers from being loaded by the same OpenCode server.
function Get-RuneProfiles {
  if(!$env:APPDATA){return @()}
  @('rune-opencode.stable','rune-opencode','rune-opencode.beta','rune-opencode.debug') | ForEach-Object {Join-Path $env:APPDATA $_}
}
function Get-RuneProfile([string]$Channel='Auto'){
  $profiles=@(Get-RuneProfiles)
  if(!$profiles.Count){return $null}
  if($Channel -ne 'Auto'){
    $index=[array]::IndexOf(@('Stable','Dev','Beta','Debug'),$Channel)
    if($index -lt 0){throw 'Unknown Rune channel'}
    if(!(Test-Path -LiteralPath $profiles[$index] -PathType Container)){throw 'Start the selected OpenCode Desktop channel once, then quit.'}
    return $profiles[$index]
  }
  $existing=@($profiles | Where-Object {Test-Path -LiteralPath $_ -PathType Container})
  $installed=@($existing | Where-Object {Test-Path -LiteralPath (Join-Path $_ 'plugins\temp-sanitize')})
  if($installed.Count -gt 1){throw 'Multiple Temp Sanitize Rune profiles; specify a channel.'}
  if($installed.Count -eq 1){return $installed[0]}
  if($existing -contains $profiles[0]){return $profiles[0]}
  if($existing.Count -eq 1){return $existing[0]}
  if($existing.Count -gt 1){throw 'Multiple Rune profiles; specify a channel.'}
  return $null
}
function Get-RuneRoot {
  if($env:OPENCODE_CONFIG_DIR){return Get-Root}
  if($env:XDG_CONFIG_HOME){
    if(![IO.Path]::IsPathRooted($env:XDG_CONFIG_HOME)){throw 'XDG_CONFIG_HOME must be absolute'}
    return (Join-Path $env:XDG_CONFIG_HOME 'opencode')
  }
  return Get-Root
}
function Get-RuneGuiFiles {
  @('plugin.toml','init.js','model.js','version.js','icons\sanitize.svg') +
    @('en zh zht ko de es fr da ja pl ru uk bs ar he no br th tr hi nl id vi it ur pa az fi sv am bg bn ca cs dv dz el et fa fo hr hu hy is ka km lo lt lv mk mn ms my ne ro si sk sl sq sr tg tk uz'.Split(' ')|ForEach-Object{"locales\$_.json"})
}
function Get-RuneBackendFiles {
  @('package.json','dist\native-server.mjs','bridge-token.json','LICENSE')
}
function Assert-RuneOwned([string]$Target,[string]$Kind){
  if(!(Test-Path -LiteralPath $Target)){return}
  Assert-Safe $Target
  if($Kind -eq 'gui'){
    if(!(Test-OwnedTree $Target (@(Get-RuneGuiFiles)+@('bridge-token.js')))){throw 'Unknown files in native GUI directory; no changes made.'}
    $meta=Get-Content -LiteralPath (Join-Path $Target 'plugin.toml') -Raw
    if($meta -notmatch '(?m)^id = "temp-sanitize"\r?$'){throw 'Unexpected GUI identity'}
  }else{
    $p=Assert-Identity $Target
    $files=if($p.tempSanitizeInterface -eq 'Rune'){@(Get-RuneBackendFiles)}else{@(Get-PayloadFiles)+@('README.md')}
    if(!(Test-OwnedTree $Target $files)){throw 'Unknown files in installed server directory; no changes made.'}
  }
}
function Copy-RuneFile([string]$Source,[string]$Stage,[string]$Name){
  $src=Join-Path $Source $Name; $dst=Join-Path $Stage $Name
  Assert-Safe $src; Assert-Safe $dst
  if(!(Test-Path -LiteralPath $src -PathType Leaf)){throw "Missing native payload: $Name"}
  New-Item -ItemType Directory -Force -Path (Split-Path $dst)|Out-Null
  Copy-Item -LiteralPath $src -Destination $dst
}
function Install-Rune([string]$Source,[string]$Profile){
  if(!$Profile){throw 'Start OpenCode 2.6.0 once and close it before installing.'}
  $root=Get-RuneRoot
  if([IO.Path]::GetFullPath($root) -eq [IO.Path]::GetFullPath($Profile)){throw "Rune profile and server config root must differ."}
  $env:OPENCODE_CONFIG_DIR=$root
  $store=Get-Store
  $lock=Lock-Store $store
  $gui=Join-Path $Profile 'plugins\temp-sanitize'
  $backend=Join-Path $root 'plugins\opencode-temp-sanitize'
  $id=[Guid]::NewGuid().ToString('N')
  $guiStage=Join-Path $Profile ('.temp-sanitize-stage-'+$id)
  $guiBackup=Join-Path $Profile ('.temp-sanitize-backup-'+$id)
  $backendStage=Join-Path $store ('rune-stage-'+$id)
  $backendBackup=Join-Path $store ('rune-backup-'+$id)
  $guiMoved=$false; $backendMoved=$false; $guiNew=$false; $backendNew=$false
  try{
    foreach($other in @(Get-RuneProfiles)){
      if($other -ne $Profile -and (Test-Path -LiteralPath (Join-Path $other 'plugins\temp-sanitize'))){throw 'Another Rune profile uses the shared server plugin. Uninstall it first.'}
    }
    foreach($p in @($Profile,$root,$gui,$backend,$guiStage,$backendStage)){Assert-Safe $p}
    Assert-RuneOwned $gui 'gui'; Assert-RuneOwned $backend 'backend'
    $p=Assert-Identity $Source
    if($p.version -notmatch '^\d+\.\d+\.\d+$'){throw 'Invalid version'}
    $manifest=(Get-Content -LiteralPath (Join-Path $Source 'dist\rune\plugin.toml') -Raw)
    if($manifest -notmatch '(?m)^id = "temp-sanitize"\r?$' -or $manifest -notmatch ('(?m)^version = "'+[regex]::Escape($p.version)+'"\r?$') -or $manifest -notmatch '(?m)^contract = "1\.21"\r?$'){throw 'Native manifest mismatch'}
    if(Test-Path -LiteralPath $backend){
      $old=Assert-Identity $backend
      if([version]$old.version -gt [version]$p.version){throw 'Refusing to downgrade installed server'}
    }
    New-Item -ItemType Directory -Path $guiStage,$backendStage|Out-Null
    foreach($file in @(Get-RuneGuiFiles)){Copy-RuneFile (Join-Path $Source 'dist\rune') $guiStage $file}
    foreach($file in @('dist\native-server.mjs','LICENSE')){Copy-RuneFile $Source $backendStage $file}
    $utf8=[Text.UTF8Encoding]::new($false)
    $bytes=New-Object byte[] 32
    $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
    try{$rng.GetBytes($bytes)}finally{$rng.Dispose()}
    $token=[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
    $guiData=ConvertTo-Json -InputObject ([ordered]@{token=$token;directory=$root}) -Compress
    [IO.File]::WriteAllText((Join-Path $guiStage 'bridge-token.js'),('module.exports = '+$guiData+';'),$utf8)
    [IO.File]::WriteAllText((Join-Path $backendStage 'bridge-token.json'),(ConvertTo-Json -InputObject @{token=$token} -Compress),$utf8)
    $native=[ordered]@{name=$p.name;version=$p.version;private=$true;type='module';tempSanitizeInterface='Rune';main='./dist/native-server.mjs';exports=[ordered]@{'.'='./dist/native-server.mjs';'./server'='./dist/native-server.mjs'}}
    [IO.File]::WriteAllText((Join-Path $backendStage 'package.json'),($native|ConvertTo-Json -Depth 8),$utf8)
    Assert-RuneOwned $guiStage 'gui'; Assert-RuneOwned $backendStage 'backend'
    Cancel-LegacyPending $store
    New-Item -ItemType Directory -Force -Path (Split-Path $gui),(Split-Path $backend)|Out-Null
    if(Test-Path -LiteralPath $gui){[IO.Directory]::Move($gui,$guiBackup);$guiMoved=$true}
    if(Test-Path -LiteralPath $backend){[IO.Directory]::Move($backend,$backendBackup);$backendMoved=$true}
    [IO.Directory]::Move($backendStage,$backend);$backendNew=$true
    [IO.Directory]::Move($guiStage,$gui);$guiNew=$true
    Write-Host "Temp Sanitize $($p.version) installed for Rune. Restart OpenCode, enable the plugin and approve server-write. Select Sidebar."
    if($backendMoved){Write-Host "Previous server installation preserved at $backendBackup"}
    if($guiMoved){Write-Host "Previous GUI installation preserved at $guiBackup"}
  }catch{
    $failure=$_
    # Restore only directories moved by this transaction. Preserve recovery data on failure.
    if($guiNew){[IO.Directory]::Move($gui,$guiStage)}
    if($backendNew){[IO.Directory]::Move($backend,$backendStage)}
    if($backendMoved){[IO.Directory]::Move($backendBackup,$backend)}
    if($guiMoved){[IO.Directory]::Move($guiBackup,$gui)}
    throw $failure
  }finally{
    try{
      if(Test-Path -LiteralPath $guiStage){$null=Remove-OwnedTree $guiStage (@(Get-RuneGuiFiles)+@('bridge-token.js'))}
      if(Test-Path -LiteralPath $backendStage){$null=Remove-OwnedTree $backendStage @(Get-RuneBackendFiles)}
    }finally{$lock.Dispose()}
  }
}
function Uninstall-Rune([string]$Profile){
  if(!$Profile){throw 'Select the installed Rune profile'}
  $root=Get-RuneRoot;$env:OPENCODE_CONFIG_DIR=$root
  $store=Get-Store;$lock=Lock-Store $store
  try{
    $gui=Join-Path $Profile 'plugins\temp-sanitize';$backend=Join-Path $root 'plugins\opencode-temp-sanitize'
    Assert-RuneOwned $gui 'gui';Assert-RuneOwned $backend 'backend'
    if((Test-Path -LiteralPath $backend) -and (Assert-Identity $backend).tempSanitizeInterface -ne 'Rune'){throw 'Server is not a Rune installation; no changes made.'}
    foreach($other in @(Get-RuneProfiles)){if($other -ne $Profile -and (Test-Path -LiteralPath (Join-Path $other 'plugins\temp-sanitize'))){throw 'Another Rune profile uses the shared server.'}}
    $id=[Guid]::NewGuid().ToString('N');$guiBackup=Join-Path $Profile ('.temp-sanitize-backup-'+$id)
    $backendBackup=Join-Path $store ('rune-backup-'+$id)
    $moved=$false
    try{
      if(Test-Path -LiteralPath $gui){[IO.Directory]::Move($gui,$guiBackup);$moved=$true}
      if(Test-Path -LiteralPath $backend){[IO.Directory]::Move($backend,$backendBackup)}
    }catch{if($moved){[IO.Directory]::Move($guiBackup,$gui)};throw}
    Write-Host 'Native plugin removed from discovery. Settings and recovery copies preserved. Restart OpenCode.'
  }finally{$lock.Dispose()}
}
