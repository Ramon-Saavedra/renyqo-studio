$ErrorActionPreference  =  'Stop'
$env:PSModulePath  =  Join-Path $PSHOME 'Modules'
$compiler  =  'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source  =  Join-Path $PSScriptRoot 'JobHost.cs'
$root  =  Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'RenyqoStudio'
if ($root.Contains('#!sandbox.'))  {
    throw 'Canonical private runtime required'
}
$build  =  Join-Path $root ('tools/windows-job-host/' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $build -Force | Out-Null
$artifact  =  Join-Path $build 'JobHost.exe'
$reference  =  Join-Path (Split-Path $compiler) 'mscorlib.dll'
$systemReference  =  Join-Path (Split-Path $compiler) 'System.dll'
$flags  =  @(
    ('/reference:' + $systemReference)
    '/noconfig'
    '/nostdlib'
    ('/reference:' + $reference)
    '/nologo'
    '/target:exe'
    '/platform:x64'
    '/optimize+'
    ('/out:' + $artifact)
    $source
)
& $compiler @flags
if ($LASTEXITCODE -ne 0)  {
    throw 'Helper build failed'
}
$manifest  =  [ordered]@{
    protocolVersion  =  2
    buildScriptSha256  =  (Get-FileHash $PSCommandPath -Algorithm SHA256).Hash
    sourceSha256  =  (Get-FileHash $source -Algorithm SHA256).Hash
    compiler  =  $compiler
    compilerVersion  =  (Get-Item $compiler).VersionInfo.FileVersion
    compilerSha256  =  (Get-FileHash $compiler -Algorithm SHA256).Hash
    references  =  @(
        @{
            file  =  $reference; sha256  =  (Get-FileHash $reference -Algorithm SHA256).Hash
        }
        @{
            file  =  $systemReference; sha256  =  (Get-FileHash $systemReference -Algorithm SHA256).Hash
        }
    )
    flags  =  $flags
    artifact  =  $artifact
    artifactSha256  =  (Get-FileHash $artifact -Algorithm SHA256).Hash
    runtime  =  (& $artifact --version)
    builtAt  =  [DateTime]::UtcNow.ToString('o')
    byteIdentical  =  $false
}
[IO.File]::WriteAllText(
    (Join-Path $build 'manifest.json'),
    ($manifest | ConvertTo-Json -Depth 5),
    [Text.UTF8Encoding]::new($false)
)
$manifest | ConvertTo-Json -Depth 5
