param([Parameter(Mandatory = $true)][string]$ImagePath)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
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

function Read-ImagePass($sx, $sy, $contrast, $offset = 0, $span = $originalWidth, $mode = "normal") {
    $width = [int]($span * $sx)
    $height = [int]($originalHeight * $sy)
    $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    $writer = New-Object Windows.Storage.Streams.DataWriter $stream

    $scaled = $null
    $graphics = $null
    $memory = $null
    $bitmap = $null
    try {
        $scaled = New-Object System.Drawing.Bitmap ($width + 2*$pad), ($height + 2*$pad)
        $graphics = [System.Drawing.Graphics]::FromImage($scaled)
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        if ($mode -eq 'percent') {
            $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
        }
        $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $attributes = New-Object System.Drawing.Imaging.ImageAttributes
        try {
            $graphics.Clear([Drawing.Color]::White)
            if ($contrast) {
                $matrix = New-Object Drawing.Imaging.ColorMatrix
                for ($channel = 0; $channel -lt 3; $channel++) {
                    $weights = if ($mode -eq 'labels') { @(-0.2,-1.3,-0.2) } else { @(-0.5,-1.2,-0.5) }
                    $matrix[$channel,0] = $matrix[$channel,1] = $matrix[$channel,2] = $weights[$channel]
                    $matrix[4,$channel] = if ($mode -eq 'labels') { 1.45 } else { 1.55 }
                }
                $attributes.SetColorMatrix($matrix)
            }
            $target = New-Object Drawing.Rectangle $pad,$pad,$width,$height
            if ($mode -eq 'digits') {
                $graphics.DrawImage($mask,$target,0,0,$span,$originalHeight,[Drawing.GraphicsUnit]::Pixel,$attributes)
            } else {
                $graphics.DrawImage($source,$target,$offset,0,$span,$originalHeight,[Drawing.GraphicsUnit]::Pixel,$attributes)
            }
        } finally { $attributes.Dispose() }
        $memory = New-Object System.IO.MemoryStream
        $scaled.Save($memory, [System.Drawing.Imaging.ImageFormat]::Png)
        $writer.WriteBytes($memory.ToArray())
        $null = Await-WinRT ($writer.StoreAsync()) ([uint32])
        $null = $writer.DetachStream()
        $stream.Seek(0)
        $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result = Await-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        $lines = @($result.Lines | ForEach-Object {
            $words = @($_.Words | ForEach-Object {
                @{text = $_.Text; x = $offset + ($_.BoundingRect.X - $pad) / $sx; y = ($_.BoundingRect.Y - $pad) / $sy; width = $_.BoundingRect.Width / $sx; height = $_.BoundingRect.Height / $sy}
            })
            @{words = $words}
        })
        if ($mode -eq 'digits') {
            foreach ($line in $lines) {
                foreach ($word in $line.words) {
                    $cy = $word.y + $word.height / 2
                    foreach ($band in $bands) {
                        if ($band.Top -le $cy -and $cy -lt $band.Bottom) {
                            $word.inkLeft = $offset + $band.Left
                            $word.inkRight = $offset + $band.Right
                            break
                        }
                    }
                }
            }
        }
        return @{lines = $lines; mode = $mode}
    } finally {
        if ($bitmap) { $bitmap.Dispose() }
        if ($memory) { $memory.Dispose() }
        if ($graphics) { $graphics.Dispose() }
        if ($scaled) { $scaled.Dispose() }

        $writer.Dispose()
        $stream.Dispose()
    }

}
$source = [System.Drawing.Image]::FromFile($ImagePath)
try {
    $originalWidth = $source.Width
    $originalHeight = $source.Height
    $limit = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    $pad = [Math]::Min(48, [Math]::Max(0, [Math]::Floor(($limit - [Math]::Max($originalWidth, $originalHeight)) / 2)))
    $available = $limit - 2 * $pad
    $maxScale = [Math]::Min($available / [Math]::Max($originalWidth, $originalHeight),
        [Math]::Sqrt(16000000.0 / ($originalWidth * [double]$originalHeight)))
    $scale = [Math]::Min(3, $maxScale)
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) { throw 'Windows OCR is unavailable' }

    $passes = @()
    $failed = 0
    function Add-Pass($sx, $sy, $contrast, $offset = 0, $span = $originalWidth, $mode = "normal") {
        try {
            $script:passes += Read-ImagePass $sx $sy $contrast $offset $span $mode
        } catch { $script:failed++ }
    }
    Add-Pass $scale $scale $false
    $small = [Math]::Min(2, $scale)
    Add-Pass $small $small $true
    # Wider glyphs help Windows recognize thousands separators.
    if ($passes.lines.words.text -match '^(Volume|Change%?|Ticker)$') {
        $change = $passes.lines.words | Where-Object { $_.text -match '^Chan(?:ge?|\*)?(?:[.\u2026]+)?%?$' } | Select-Object -First 1
        $volume = $passes.lines.words | Where-Object { $_.text -match '^Volu(?:m|rn)e$' -and $_.x -gt $change.x -and
            [Math]::Abs($_.y - $change.y) -lt $_.height } | Select-Object -First 1
        if ($change -and $volume) {
            $unit = $volume.height
            $heading = @($passes.lines.words | Where-Object { [Math]::Abs($_.y - $volume.y) -lt $unit })
            $cap = $heading | Where-Object text -eq 'Cap' | Select-Object -First 1
            if (-not $cap) {
                $cap = $heading | Where-Object { $_.text -match '^Market[.\u2026]+$' } | Select-Object -First 1
            }
            $price = $heading | Where-Object text -eq 'Price' | Select-Object -First 1
            $top = [int]($volume.y + 1.6*$unit)
            $sector = $heading | Where-Object text -eq 'Sector' | Select-Object -First 1
            $country = $heading | Where-Object text -eq 'Country' | Select-Object -First 1
            if ($sector -and $country -and $country.x -gt $sector.x) {
                $offset = [Math]::Max(0,[int]($sector.x - .55*$unit))
                $span = [int]($country.x - .55*$unit) - $offset
                $zoom = [Math]::Min(3.5, $available / [Math]::Max($originalHeight,$span))
                Add-Pass $zoom $zoom $false $offset $span 'labels'
            }
            if ($cap -and $price -and $cap.x -gt 0) {
                $zoom = [Math]::Min(4, $available / [Math]::Max($originalHeight,$cap.x))
                Add-Pass $zoom $zoom $true 0 ([int]$cap.x) 'labels'
                $start = [int]($cap.x + $cap.width + .35*$unit)
                $width = [int]($price.x - $unit) - $start
                if ($width -gt 2*$unit -and $width -lt 6*$unit -and $top -lt $originalHeight) {
                    Add-Pass $small $small $false $start $width 'ratio'
                    Add-Pass $zoom $zoom $false $start $width 'ratio'
                    try {
                        Add-Type -Path "$PSScriptRoot/ScreenTablePixels.cs" -ReferencedAssemblies System.Drawing
                        $marks = @([ScreenTablePixels]::Dashes($source,$start,$width,$top,$unit) | ForEach-Object {
                            @{text='-'; x=$_.X; y=$_.Y - .5*$unit; width=$_.Width; height=$unit}
                        })
                        $passes += @{mode='ratio'; lines=@(@{words=$marks})}
                    } catch { $failed++ }
                }
            }
            $sign = $passes.lines.words | Where-Object { $_.text -like '*%' -and $_.x -ge $change.x-2 -and
                $_.x -lt $volume.x -and [Math]::Abs($_.y - $volume.y) -lt $unit } | Select-Object -First 1
            # Narrow layouts hide the percent sign. Locate the right edge in the body.
            $changeEnd = $null
            if ($sign) {
                $changeEnd = $sign.x + $sign.width
            } else {
                $edges = @($passes.lines.words | Where-Object {
                    $_.y -gt $top -and $_.x -ge $change.x - 2*$unit -and $_.x -lt $change.x + $change.width -and
                    $_.text -match '^[+-]?\d+[.,]\d{2}(?:96|%)$'
                } | ForEach-Object { $_.x + $_.width } | Sort-Object)
                $changeEnd = if ($edges.Count -ge 3) { $edges[[int][Math]::Floor($edges.Count/2)] } else { $change.x + $change.width }
            }
            if ($changeEnd -lt $volume.x) {
                $left = [int]($changeEnd + .5*$unit)
                $span = [Math]::Min($originalWidth - $left, [int]($volume.x + $volume.width + .25*$unit) - $left)
                if ($span -gt $unit -and $span -lt 24*$unit -and $top -lt $originalHeight) {
                    $mask = $null
                    try {
                        if (-not ('ScreenTablePixels' -as [type])) {
                            Add-Type -Path "$PSScriptRoot/ScreenTablePixels.cs" -ReferencedAssemblies System.Drawing
                        }
                        $mask = [ScreenTablePixels]::Digits($source,$left,$span,$top,[int]$unit)
                        $bands = [ScreenTablePixels]::Bands($mask)
                        foreach ($size in @(@(2,2),@(2.5,3),@(3.5,3))) {
                            Add-Pass ([Math]::Min($available/$span,$size[0])) ([Math]::Min($available/$originalHeight,$size[1])) $false $left $span 'digits'
                        }
                    } catch { $failed++ }
                    finally { if ($mask) { $mask.Dispose() } }
                }
            }
        }
        foreach ($ratio in @(1.5, 1.625)) {
            $sy = [Math]::Min($small, [Math]::Min($available / ($originalWidth * $ratio), $maxScale / [Math]::Sqrt($ratio)))
            Add-Pass ($sy * $ratio) $sy $false 0 $originalWidth 'wide'
            if ($change) {
                # Check the percent glyph independently without smoothing.
                $left = [Math]::Max(0, [int]($change.x - 1.4 * $change.height))
                $end = if ($changeEnd) { $changeEnd + $unit } else { $change.x + $change.width + 2.5*$change.height }
                $span = [Math]::Min($originalWidth - $left, [int]$end - $left)
                $zoom = if ($ratio -eq 1.5) { $small } else { $small * 1.25 }
                Add-Pass ([Math]::Min($zoom,$available/$span)) $small $false $left $span 'percent'
            }
        }
    }
    if (!$passes.Count) { throw 'Windows OCR failed' }
    $output = @{passes = $passes; failed = $failed; width = $originalWidth; height = $originalHeight}
    [Console]::Out.Write((ConvertTo-Json -InputObject $output -Depth 8 -Compress))
} finally { $source.Dispose() }
