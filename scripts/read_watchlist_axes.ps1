param([Parameter(Mandatory = $true)][string]$ImagePath)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
function Await-WinRT($Operation, [type]$ResultType) {
    $method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    $task = $method.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    $task.GetAwaiter().GetResult()
}
$source = [System.Drawing.Bitmap]::FromFile($ImagePath)
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { throw 'Windows OCR is unavailable' }
try {
    $crops = @(
        @{name='right'; x=[Math]::Max(0,$source.Width-52); y=0; w=[Math]::Min(52,$source.Width); h=$source.Height},
        @{name='bottom'; x=0; y=[Math]::Max(0,$source.Height-55); w=$source.Width; h=[Math]::Min(55,$source.Height)}
    )
    $out = @()
    foreach ($crop in $crops) {
        $bitmap = New-Object System.Drawing.Bitmap ($crop.w * 3), ($crop.h * 3)
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $memory = New-Object System.IO.MemoryStream
        try {
            $matrix = New-Object System.Drawing.Imaging.ColorMatrix
            $matrix.Matrix00=0; $matrix.Matrix10=4; $matrix.Matrix20=0
            $matrix.Matrix01=0; $matrix.Matrix11=4; $matrix.Matrix21=0
            $matrix.Matrix02=0; $matrix.Matrix12=4; $matrix.Matrix22=0
            $attributes = New-Object System.Drawing.Imaging.ImageAttributes
            $attributes.SetColorMatrix($matrix)
            $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
            $rect = New-Object System.Drawing.Rectangle 0,0,($crop.w*3),($crop.h*3)
            $graphics.DrawImage($source,$rect,$crop.x,$crop.y,$crop.w,$crop.h,[System.Drawing.GraphicsUnit]::Pixel,$attributes)
            $bitmap.Save($memory,[System.Drawing.Imaging.ImageFormat]::Png)
            $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
            $writer = New-Object Windows.Storage.Streams.DataWriter $stream
            $writer.WriteBytes($memory.ToArray())
            $null = Await-WinRT ($writer.StoreAsync()) ([uint32])
            $null = $writer.DetachStream(); $stream.Seek(0)
            $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $softwareBitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            $result = Await-WinRT ($engine.RecognizeAsync($softwareBitmap)) ([Windows.Media.Ocr.OcrResult])
            foreach ($line in $result.Lines) {
                foreach ($word in $line.Words) {
                    $rect = $word.BoundingRect
                    $out += @{axis=$crop.name; text=$word.Text; x=($crop.x+$rect.X/3); y=($crop.y+$rect.Y/3); w=($rect.Width/3); h=($rect.Height/3)}
                }
            }
        } finally { $memory.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }
    }
    ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
} finally { $source.Dispose() }
