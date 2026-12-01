Add-Type -AssemblyName System.Drawing
$bmp = [System.Drawing.Bitmap]::FromFile('C:\Users\ajays\.gemini\antigravity\brain\e34b7b4e-2414-4514-9f17-0b1b28c92631\simsim_beauty_true.png')
Write-Host "--- Scanning rows 420, 440, 465 across X 20..250 ---"
for ($x = 20; $x -le 250; $x += 10) {
    $c425 = $bmp.GetPixel($x, 425)
    $c465 = $bmp.GetPixel($x, 465)
    if ($c425.R -ne 250 -or $c425.G -ne 245 -or $c425.B -ne 236 -or $c465.R -ne 250 -or $c465.G -ne 245) {
        Write-Host ("X={0:D3} Y=425:({1},{2},{3}) | Y=465:({4},{5},{6})" -f $x, $c425.R, $c425.G, $c425.B, $c465.R, $c465.G, $c465.B)
    }
}
$bmp.Dispose()
