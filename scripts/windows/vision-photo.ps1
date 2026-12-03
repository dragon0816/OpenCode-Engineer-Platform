$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$inputImage = [IO.MemoryStream]::new()
try {
    [Console]::OpenStandardInput().CopyTo($inputImage)
    $inputImage.Position = 0
    $image = [Drawing.Image]::FromStream($inputImage)
    try {
        $edge = [Math]::Max($image.Width, $image.Height)
        if ($edge -le 1280 -and $inputImage.Length -le 600KB) { return }
        if ([long]$image.Width * $image.Height -gt 64000000) { exit 3 }

        # GDI+ exposes the EXIF tag without applying it to the pixels.
        if ($image.PropertyIdList -contains 274) {
            $orientation = $image.GetPropertyItem(274).Value[0]
            $rotation = switch ($orientation) {
                2 { 'RotateNoneFlipX' }
                3 { 'Rotate180FlipNone' }
                4 { 'Rotate180FlipX' }
                5 { 'Rotate90FlipX' }
                6 { 'Rotate90FlipNone' }
                7 { 'Rotate270FlipX' }
                8 { 'Rotate270FlipNone' }
            }
            if ($rotation) { $image.RotateFlip([Drawing.RotateFlipType]$rotation) }
        }
        $scale = [Math]::Min(1.0, 1280.0 / $edge)
        $width = [Math]::Max(1, [int]($image.Width * $scale))
        $height = [Math]::Max(1, [int]($image.Height * $scale))
        $bitmap = [Drawing.Bitmap]::new($width, $height, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
        try {
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            try {
                $graphics.Clear([Drawing.Color]::White)
                $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.DrawImage($image, 0, 0, $width, $height)
            } finally { $graphics.Dispose() }
            $encoder = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
            $parameters = [Drawing.Imaging.EncoderParameters]::new(1)
            $encoded = [IO.MemoryStream]::new()
            try {
                $parameters.Param[0] = [Drawing.Imaging.EncoderParameter]::new([Drawing.Imaging.Encoder]::Quality, [long]88)
                $bitmap.Save($encoded, $encoder, $parameters)
                if ($scale -lt 1 -or $encoded.Length -lt $inputImage.Length) {
                    $encoded.WriteTo([Console]::OpenStandardOutput())
                }
            } finally { $encoded.Dispose(); $parameters.Dispose() }
        } finally { $bitmap.Dispose() }
    } finally { $image.Dispose() }
} finally { $inputImage.Dispose() }
