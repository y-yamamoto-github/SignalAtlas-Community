# Collect the terms from the actual packages used to publish the Windows desktop app.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string]$Project,
    [Parameter(Mandatory)] [string]$OutputFile
)
$ErrorActionPreference = 'Stop'

$report = dotnet msbuild $Project -nologo -v:q -p:Configuration=Release -target:ResolveFrameworkReferences -getItem:ResolvedRuntimePack,ResolvedAppHostPack -getProperty:ProjectAssetsFile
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
    'Microsoft.NETCore.App.Host.win-x64' = @('LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT')
}
$resolvedPacks = @($build.Items.ResolvedRuntimePack) + @($build.Items.ResolvedAppHostPack)
foreach ($id in $packFiles.Keys) {
    $pack = $resolvedPacks | Where-Object NuGetPackageId -eq $id | Select-Object -First 1
    if (!$pack.PackageDirectory) { throw "The build did not resolve $id." }
    Add-PackageNotices "$id $($pack.NuGetPackageVersion)" $pack.PackageDirectory $packFiles[$id]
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
