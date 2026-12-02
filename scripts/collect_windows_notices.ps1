# Collect the terms from the actual packages used to publish the Windows desktop app.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string]$Project,
    [Parameter(Mandatory)] [string]$OutputFile
)
$ErrorActionPreference = 'Stop'

$report = dotnet msbuild $Project -nologo -v:q -p:Configuration=Release -target:ResolveFrameworkReferences -getItem:ResolvedRuntimePack,ResolvedSingleFileHostPack -getProperty:ProjectAssetsFile
if ($LASTEXITCODE -ne 0) { throw 'Could not determine the runtime packs used by the build.' }
$build = ($report -join [Environment]::NewLine) | ConvertFrom-Json
$assets = Get-Content -LiteralPath $build.Properties.ProjectAssetsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$sections = [Collections.Generic.List[string]]::new()
$sections.Add('Third-party notices for the Signal Atlas Windows executable')
$sections.Add('Additional Microsoft terms for Windows .NET binaries: https://github.com/dotnet/core/blob/main/license-information-windows.md')

function Add-PackageNotices([string]$name, [string]$directory, [string[]]$files) {
    foreach ($file in $files) {
        $path = Join-Path $directory $file
        $sections.Add("--- $name / $file ---")
        $sections.Add([IO.File]::ReadAllText($path))
    }
}

$packFiles = [ordered]@{
    'Microsoft.NETCore.App.Runtime.win-x64' = @('LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT')
    'Microsoft.WindowsDesktop.App.Runtime.win-x64' = @('LICENSE')
}
foreach ($id in $packFiles.Keys) {
    $pack = $build.Items.ResolvedRuntimePack | Where-Object NuGetPackageId -eq $id | Select-Object -First 1
    if (!$pack.PackageDirectory) { throw "The build did not resolve $id." }
    Add-PackageNotices "$id $($pack.NuGetPackageVersion)" $pack.PackageDirectory $packFiles[$id]
}

# An SDK-installed host includes the binary but may omit the license files and NuGet metadata.
$hostPack = @($build.Items.ResolvedSingleFileHostPack)[0]
if (!$hostPack.PackageDirectory) { throw 'No single-file host pack was resolved for the Windows build.' }
$hostDirectory = Get-Item -LiteralPath $hostPack.PackageDirectory
$hostId = 'Microsoft.NETCore.App.Host.win-x64'
$version = $hostDirectory.Name
if ($hostDirectory.Parent.Name -ine $hostId -or $version -notmatch '^\d+\.\d+\.\d+$') {
    throw "Unexpected single-file host pack: $hostDirectory"
}
$hostFiles = @('LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT')
if ((Test-Path (Join-Path $hostDirectory.FullName $hostFiles[0])) -and
    (Test-Path (Join-Path $hostDirectory.FullName $hostFiles[1]))) {
    Add-PackageNotices "$hostId $version" $hostDirectory.FullName $hostFiles
} else {
    # Use only the notice entries from the matching official package; never execute its contents.
    $id = $hostId.ToLowerInvariant()
    $url = "https://api.nuget.org/v3-flatcontainer/$id/$version/$id.$version.nupkg"
    $archivePath = [IO.Path]::GetTempFileName()
    try {
        Invoke-WebRequest -UseBasicParsing $url -OutFile $archivePath
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
        try {
            foreach ($file in $hostFiles) {
                $entry = $archive.GetEntry($file)
                if (!$entry) { throw "Missing $file in $hostId $version" }
                $reader = [IO.StreamReader]::new($entry.Open())
                try {
                    $sections.Add("--- $hostId $version / $file ---")
                    $sections.Add($reader.ReadToEnd())
                } finally { $reader.Dispose() }
            }
        } finally { $archive.Dispose() }
    } finally { Remove-Item -LiteralPath $archivePath -Force }
}

$webView = $assets.libraries.PSObject.Properties | Where-Object Name -like 'Microsoft.Web.WebView2/*' | Select-Object -First 1
if (!$webView) { throw 'WebView2 is missing from the restored project assets.' }
$webViewDirectory = foreach ($folder in $assets.packageFolders.PSObject.Properties.Name) {
    $path = Join-Path $folder $webView.Value.path
    if (Test-Path -LiteralPath $path -PathType Container) { $path; break }
}
if (!$webViewDirectory) { throw "Could not find the restored package for $($webView.Name)." }
Add-PackageNotices $webView.Name $webViewDirectory @('LICENSE.txt', 'NOTICE.txt')

[IO.File]::WriteAllText($OutputFile, ($sections -join ([Environment]::NewLine * 2)), [Text.UTF8Encoding]::new($false))
