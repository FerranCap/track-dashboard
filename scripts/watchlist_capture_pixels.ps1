param([Parameter(Mandatory = $true)][string]$ImagePath,
      [Parameter(Mandatory = $true)][string]$OutputPath)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Bitmap]::FromFile($ImagePath)
try {
    $image.Save($OutputPath, [System.Drawing.Imaging.ImageFormat]::Bmp)
} finally {
    $image.Dispose()
}
