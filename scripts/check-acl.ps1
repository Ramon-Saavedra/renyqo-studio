$ErrorActionPreference = 'Stop'
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'RenyqoStudio'
if ($root.Contains('#!sandbox.')) {
    throw 'Canonical private runtime required'
}
$userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($userSid,
    'S-1-5-18')
$paths = @($root,
    (Join-Path $root 'config'),
    (Join-Path $root 'tools'),
    (Join-Path $root 'tmp'),
    (Join-Path $root 'pnpm-store'),
    (Join-Path $root 'config/installation.json'),
    (Join-Path $root 'tools/manifest.json'))
foreach ($target in $paths) {
    if ((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Reparse runtime path denied'
    }
    $item = Get-Item -LiteralPath $target -Force
    if ($item.PSIsContainer) {
        $acl = [IO.Directory]::GetAccessControl($target)
    } else {
        $acl = [IO.File]::GetAccessControl($target)
    }
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($owner -ne $userSid) {
        throw 'Unexpected runtime owner'
    }
    $rules = $acl.GetAccessRules($true,
        $true,
        [Security.Principal.SecurityIdentifier])
    foreach ($rule in $rules) {
        if ($rule.IdentityReference.Value -notin $allowed -or
            $rule.AccessControlType -ne 'Allow') {
            throw 'Unexpected runtime access rule'
        }
    }
    foreach ($sid in $allowed) {
        if (-not ($rules | Where-Object  {
                $_.IdentityReference.Value -eq $sid -and
                ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl
            } )) {
            throw 'Missing private access rule'
        }
    }
}
@{
    privateAclVerified = $true
    ownerSid = $userSid
    checked = $paths.Count
}  | ConvertTo-Json
