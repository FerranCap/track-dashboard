$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root 'desktop-app'
$libraries = Join-Path ${env:ProgramFiles} 'Git\mingw64\bin'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
New-Item -ItemType Directory -Force $output | Out-Null
foreach ($name in @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll')) {
    Copy-Item (Join-Path $libraries $name) $output -Force
}
$loader = Join-Path ${env:ProgramFiles} 'Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\ModelBuilder\runtimes\win-x64\native\WebView2Loader.dll'
if (Test-Path $loader) {
    Copy-Item $loader $output -Force
} elseif (-not (Test-Path (Join-Path $output 'WebView2Loader.dll'))) {
    throw 'WebView2Loader.dll was not found.'
}
& $compiler /nologo /target:winexe /platform:x64 "/out:$output\Track Dashboard.exe" "/win32icon:$root\output\imagegen\track-study-icon.ico" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/reference:$output\Microsoft.Web.WebView2.Core.dll" "/reference:$output\Microsoft.Web.WebView2.WinForms.dll" "$root\scripts\desktop_app.cs"
if ($LASTEXITCODE -ne 0) { throw 'Desktop application build failed.' }
