$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$project = Join-Path $root "desktop/windows/SignalAtlas.csproj"
$stage = Join-Path ([IO.Path]::GetTempPath()) ("signal-atlas-" + [Guid]::NewGuid())

try {
    dotnet publish $project -c Release -o $stage
    if ($LASTEXITCODE -ne 0) { throw "Windows desktop build failed." }
    $exe = Join-Path $stage "SignalAtlas-Windows-x64.exe"
    if (!(Test-Path -LiteralPath $exe)) { throw "The Windows executable is missing." }
    $notices = Join-Path $stage "SignalAtlas-Windows-THIRD-PARTY-NOTICES.txt"
    & (Join-Path $PSScriptRoot "collect_windows_notices.ps1") -Project $project -OutputFile $notices
    $out = Join-Path $root "dist"
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    Copy-Item -LiteralPath $exe, $notices -Destination $out -Force
    Get-Item (Join-Path $out "SignalAtlas-Windows-x64.exe")
} finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
