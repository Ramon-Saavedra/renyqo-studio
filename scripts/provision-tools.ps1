param([switch]$Authorize)
$ErrorActionPreference = 'Stop'
foreach ($entry in [Environment]::GetEnvironmentVariables().Keys) {
    if ($entry -match '^(npm_|pnpm_|corepack_|NODE_OPTIONS$|NODE_PATH$)' -or
        ($entry -match '^STUDIO_' -and $entry -ine 'STUDIO_PNPM')) {
        throw 'Unsupported toolchain environment override'
    }
}
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'RenyqoStudio'
if ($root.Contains('#!sandbox.')) {
    throw 'Canonical private runtime required'
}
$nodeSource = 'https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip'
$checksumsSource = 'https://nodejs.org/dist/v22.24.0/SHASUMS256.txt'
$nodeExpected = '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'
$wrapperSource = 'https://registry.npmjs.org/pnpm/-/pnpm-12.30.1.tgz'
$wrapperExpected = 'sha512-0JdxXTt7A5M0KP4GdNvOvY/rpz0IoF2eAoATiEa0rv7PVti/gJ/KDNfnNi8o4Wy1/dX82e/9W0QmnamJXUrHqQ=='
$nativeSource = 'https://registry.npmjs.org/@pnpm/exe.win32-x64/-/exe.win32-x64-12.30.1.tgz'
$nativeExpected = 'sha512-Hbt0eh8yhs+cVO++47lpDbIa37CzlNEWWl+eS9UZh1BNpwdxtF33S0A905EoIbDGq+h773UYqAHBjdiHm2RE1Q=='
if (-not $Authorize) {
    @{
        node = $nodeSource
        nodeSha256 = $nodeExpected
        pnpm = $wrapperSource
        pnpmIntegrity = $wrapperExpected
        native = $nativeSource
        nativeIntegrity = $nativeExpected
        destination = $root
        requiresExplicitHumanProvisioning = $true
    }  | ConvertTo-Json
    return
}
if (Test-Path -LiteralPath (Join-Path $root 'tools/node/22.24.0')) {
    throw 'Tools already exist; use doctor. Refusing overwrite'
}
if (Test-Path -LiteralPath (Join-Path $root 'tools/pnpm/12.30.1')) {
    throw 'Tools already exist; use doctor. Refusing overwrite'
}
if (Test-Path -LiteralPath $root) {
    throw 'Existing private root requires ownership review before first provisioning'
}
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
New-Item -ItemType Directory -Path $root | Out-Null
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetOwner($user)
$acl.SetAccessRuleProtection($true,
    $false)
foreach ($sid in @($user,
    [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,
        'FullControl',
        'ContainerInherit,ObjectInherit',
        'None',
        'Allow'))
}
[IO.Directory]::SetAccessControl($root,
    $acl)
foreach ($relative in @('tools/node',
    'tools/pnpm',
    'pnpm-store',
    'tmp',
    'config')) {
    New-Item -ItemType Directory -Path (Join-Path $root $relative) -Force | Out-Null
}
$stage = Join-Path $root ('tmp/provision-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
$checksums = (Invoke-WebRequest -UseBasicParsing -Uri $checksumsSource).Content
if ($checksums -notmatch ($nodeExpected+'  node-v22\.24\.0-win-x64\.zip')) {
    throw 'Authoritative Node checksum changed; stop'
}
$wrapper = Invoke-RestMethod -Uri 'https://registry.npmjs.org/pnpm/12.30.1'
$native = Invoke-RestMethod -Uri 'https://registry.npmjs.org/@pnpm%2fexe.win32-x64/12.30.1'
if ($wrapper.version -cne '12.30.1' -or
    $native.version -cne '12.30.1' -or
    $wrapper.dist.integrity -cne $wrapperExpected -or
    $native.dist.integrity -cne $nativeExpected) {
    throw 'Authoritative package integrity changed; stop'
}
$nodeArchive = Join-Path $stage 'node.zip'
$wrapperArchive = Join-Path $stage 'wrapper.tgz'
$nativeArchive = Join-Path $stage 'native.tgz'
Invoke-WebRequest -UseBasicParsing -Uri $nodeSource -OutFile $nodeArchive
Invoke-WebRequest -UseBasicParsing -Uri $wrapperSource -OutFile $wrapperArchive
Invoke-WebRequest -UseBasicParsing -Uri $nativeSource -OutFile $nativeArchive
function Sha256($file) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($file)
    try {
        return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-',
            '').ToLowerInvariant()
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}
function Integrity($file) {
    $sha = [Security.Cryptography.SHA512]::Create()
    $stream = [IO.File]::OpenRead($file)
    try {
        return 'sha512-'+[Convert]::ToBase64String($sha.ComputeHash($stream))
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}
if ((Sha256 $nodeArchive) -cne $nodeExpected -or
    (Integrity $wrapperArchive) -cne $wrapperExpected -or
    (Integrity $nativeArchive) -cne $nativeExpected) {
    throw 'Integrity mismatch; stop before installation'
}
Expand-Archive -LiteralPath $nodeArchive -DestinationPath $stage
$wrapperStage = Join-Path $stage 'wrapper'
$nativeStage = Join-Path $stage 'native'
New-Item -ItemType Directory -Path $wrapperStage,$nativeStage | Out-Null
$tar = Join-Path $env:SystemRoot 'System32/tar.exe'
& $tar -xzf $wrapperArchive -C $wrapperStage
if ($LASTEXITCODE -ne 0) {
    throw 'Wrapper extraction failed'
}
& $tar -xzf $nativeArchive -C $nativeStage
if ($LASTEXITCODE -ne 0) {
    throw 'Native extraction failed'
}
$pnpmPackage = Join-Path $wrapperStage 'package'
$nativeParent = Join-Path $pnpmPackage 'node_modules/@pnpm'
New-Item -ItemType Directory -Path $nativeParent -Force | Out-Null
Move-Item -LiteralPath (Join-Path $nativeStage 'package') -Destination (Join-Path $nativeParent 'exe.win32-x64')
$node = Join-Path $root 'tools/node/22.24.0'
$pnpm = Join-Path $root 'tools/pnpm/12.30.1'
Move-Item -LiteralPath (Join-Path $stage 'node-v22.24.0-win-x64') -Destination $node
Move-Item -LiteralPath $pnpmPackage -Destination $pnpm
$nodeExe = Join-Path $node 'node.exe'
$pnpmExe = Join-Path $pnpm 'node_modules/@pnpm/exe.win32-x64/pnpm.exe'
$nodeVersion = & $nodeExe --version
Push-Location $stage
try {
    $pnpmVersion = & $pnpmExe --pm-on-fail=error --runtime-on-fail=error --version
} finally {
    Pop-Location
}
if ($nodeVersion -cne 'v22.24.0' -or
    $pnpmVersion -cne '12.30.1') {
    throw 'Actual runtime mismatch'
}
$receipt = @{
    schemaVersion = 1
    nodeSource = $nodeSource
    nodeChecksums = $checksumsSource
    nodeArchiveSha256 = $nodeExpected
    nodeVersion = $nodeVersion
    nodeSha256 = (Sha256 $nodeExe)
    pnpmSource = $wrapperSource
    pnpmNativeSource = $nativeSource
    pnpmWrapperIntegrity = $wrapperExpected
    pnpmNativeIntegrity = $nativeExpected
    pnpmVersion = $pnpmVersion
    pnpmSha256 = (Sha256 $pnpmExe)
    ownerSid = $user.Value
    createdAt = [DateTime]::UtcNow.ToString('o')
    staging = $stage
}
[IO.File]::WriteAllText((Join-Path $root 'tools/manifest.json'),
    ($receipt | ConvertTo-Json),
    [Text.UTF8Encoding]::new($false))
[IO.File]::WriteAllText((Join-Path $root 'config/installation.json'),
    (@{
        installationId = [Guid]::NewGuid().ToString()
        policyVersion = 1
        purpose = 'RenyqoStudio'
        ownerSid = $user.Value
    }  | ConvertTo-Json),
    [Text.UTF8Encoding]::new($false))
$receipt | ConvertTo-Json
