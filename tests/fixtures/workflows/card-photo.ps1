param([string] $Destination)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$bitmap = [Drawing.Bitmap]::new(920, 420)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$font = [Drawing.Font]::new('Segoe UI', 27)
try {
    $graphics.Clear([Drawing.Color]::White)
    $index = 0
    foreach ($line in @('Name: Mira Example', 'Company: Sample Workshop', 'Title: Test Engineer', 'mira@example.org')) {
        $graphics.DrawString($line, $font, [Drawing.Brushes]::Black, 45, 50 + 75 * $index)
        $index++
    }
    $format = if ($Destination.EndsWith('.jpg')) { [Drawing.Imaging.ImageFormat]::Jpeg } else { [Drawing.Imaging.ImageFormat]::Png }
    $bitmap.Save($Destination, $format)
} finally {
    $font.Dispose()
    $graphics.Dispose()
    $bitmap.Dispose()
}
