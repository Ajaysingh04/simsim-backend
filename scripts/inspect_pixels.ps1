Add-Type -AssemblyName System.Drawing
$bmp = [System.Drawing.Bitmap]::FromFile('C:\Users\ajays\.gemini\antigravity\brain\e34b7b4e-2414-4514-9f17-0b1b28c92631\simsim_live_clean2.png')
Write-Host "Image size: $($bmp.Width) x $($bmp.Height)"

# Sample down column X=70 (where Beauty icon is) and X=360 (center)
Write-Host "--- Scanning column X=70 ---"
for ($y = 50; $y -le 800; $y += 25) {
    $c = $bmp.GetPixel(70, $y)
    Write-Host ("Y={0:D3}: RGB=({1},{2},{3})" -f $y, $c.R, $c.G, $c.B)
}

# Find exact row where search box is (white R>250, G>250, B>250)
Write-Host "--- Finding borders at X=360 ---"
for ($y = 150; $y -le 700; $y += 10) {
    $c = $bmp.GetPixel(360, $y)
    if ($c.R -gt 250 -and $c.G -gt 250 -and $c.B -gt 250) {
        Write-Host "WHITE (Search bar / card) at Y=$y"
    } elseif ($c.R -eq 250 -and $c.G -eq 245 -and $c.B -eq 236) {
        Write-Host "CREAM HEADER #FAF5EC at Y=$y"
    }
}
$bmp.Dispose()
