# Layout adapted from AEP src/capabilities/business_cards/chart.py.
# Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
$rows = @(ConvertFrom-Json -InputObject $json | Where-Object { $null -ne $_ })
if ($rows.Count -gt 50) { throw 'Chart too large' }
$width = 820
$bitmap = [Drawing.Bitmap]::new($width, [Math]::Max(110, 55 + 65 * $rows.Count))
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$line = [Drawing.Pen]::new([Drawing.Color]::SteelBlue, 2)
$nameFont = [Drawing.Font]::new('Segoe UI', 13, [Drawing.FontStyle]::Bold)
$detailFont = [Drawing.Font]::new('Segoe UI', 10)
$stream = [IO.MemoryStream]::new()
try {
    $graphics.Clear([Drawing.Color]::White)
    $graphics.DrawString('Organization chart', $nameFont, [Drawing.Brushes]::MidnightBlue, 24, 13)
    $positions = @{}
    for ($index = 0; $index -lt $rows.Count; $index++) {
        $row = $rows[$index]
        $y = 52 + 65 * $index
        $parent = $null
        if ($row.manager) { $parent = $positions[$row.manager] }
        $x = if ($parent) { [Math]::Min(220, $parent.x + 24) } else { 26 }
        if ($parent) {
            $line.DashStyle = if ($row.inferred) { [Drawing.Drawing2D.DashStyle]::Dash } else { [Drawing.Drawing2D.DashStyle]::Solid }
            $graphics.DrawLine($line, $parent.x + 9, $parent.y + 54, $parent.x + 9, $y + 17)
            $graphics.DrawLine($line, $parent.x + 9, $y + 17, $x, $y + 17)
        }
        $positions[$row.id] = @{ x = $x; y = $y }
        $graphics.FillRectangle([Drawing.Brushes]::AliceBlue, $x, $y, $width - $x - 24, 54)
        $textBox = [Drawing.RectangleF]::new($x + 9, $y + 4, $width - $x - 46, 23)
        $graphics.DrawString([string]$row.name, $nameFont, [Drawing.Brushes]::MidnightBlue, $textBox)
        $detailBox = [Drawing.RectangleF]::new($x + 9, $y + 26, $width - $x - 46, 22)
        $detail = @($row.department, $row.detail) -join ' | '
        $graphics.DrawString($detail, $detailFont, [Drawing.Brushes]::Black, $detailBox)
    }
    $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
    [Console]::Out.Write([Convert]::ToBase64String($stream.ToArray()))
} finally {
    $stream.Dispose()
    $detailFont.Dispose()
    $nameFont.Dispose()
    $line.Dispose()
    $graphics.Dispose()
    $bitmap.Dispose()
}
