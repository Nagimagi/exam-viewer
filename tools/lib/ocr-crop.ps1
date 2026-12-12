param(
  [Parameter(Mandatory = $true)][string]$InputJson,
  [Parameter(Mandatory = $true)][string]$OutputJson,
  [string]$Language = 'en-GB'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

function Await($operation, $resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($operation))
  $task.Wait(-1) | Out-Null
  $task.Result
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($Language))
if (-not $engine) { throw "no OCR engine for $Language" }

$jobs = Get-Content -LiteralPath $InputJson -Raw -Encoding UTF8 | ConvertFrom-Json
$results = New-Object System.Collections.ArrayList
$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("ocrcrop-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null

try {
  $index = 0
  foreach ($job in $jobs) {
    $index++
    $source = [System.Drawing.Bitmap]::FromFile([string]$job.path)
    try {
      $x = [int]$job.x; $y = [int]$job.y; $w = [int]$job.w; $h = [int]$job.h
      $x = [Math]::Max(0, [Math]::Min($x, $source.Width - 1))
      $y = [Math]::Max(0, [Math]::Min($y, $source.Height - 1))
      $w = [Math]::Max(1, [Math]::Min($w, $source.Width - $x))
      $h = [Math]::Max(1, [Math]::Min($h, $source.Height - $y))
      $scale = if ($job.scale) { [double]$job.scale } else { 6.0 }
      $targetW = [int][Math]::Round($w * $scale)
      $targetH = [int][Math]::Round($h * $scale)

      $canvas = New-Object System.Drawing.Bitmap($targetW, $targetH)
      $graphics = [System.Drawing.Graphics]::FromImage($canvas)
      $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $graphics.Clear([System.Drawing.Color]::White)
      $crop = New-Object System.Drawing.Rectangle($x, $y, $w, $h)
      $dest = New-Object System.Drawing.Rectangle(0, 0, $targetW, $targetH)
      $graphics.DrawImage($source, $dest, $crop, [System.Drawing.GraphicsUnit]::Pixel)

      if ($job.mode -eq 'invert' -or $job.mode -eq 'gray') {
        for ($py = 0; $py -lt $targetH; $py++) {
          for ($px = 0; $px -lt $targetW; $px++) {
            $c = $canvas.GetPixel($px, $py)
            $lum = [int](0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B)
            if ($job.mode -eq 'invert') {
              $lum = 255 - $lum
            }
            if ($lum -lt 110) { $lum = 0 } elseif ($lum -gt 200) { $lum = 255 }
            $canvas.SetPixel($px, $py, [System.Drawing.Color]::FromArgb($lum, $lum, $lum))
          }
        }
      }
      $graphics.Dispose()

      $work = Join-Path $temp ("crop-{0}.png" -f $index)
      $canvas.Save($work, [System.Drawing.Imaging.ImageFormat]::Png)
      $canvas.Dispose()

      $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($work)) ([Windows.Storage.StorageFile])
      $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
      $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $ocr = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

      $text = ($ocr.Lines | ForEach-Object { $_.Text }) -join ' '
      [void]$results.Add([ordered]@{ index = $index; text = $text.Trim() })
      $stream.Dispose()
    } finally {
      if ($source) { $source.Dispose() }
    }
  }
} finally {
  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}

$json = $results | ConvertTo-Json -Depth 6 -Compress
[System.IO.File]::WriteAllText($OutputJson, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "crop ocr written: $OutputJson"
