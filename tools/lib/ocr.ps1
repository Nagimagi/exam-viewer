param(
  [Parameter(Mandatory = $true)][string]$InputJson,
  [Parameter(Mandatory = $true)][string]$OutputJson,
  [double]$Scale = 2.0,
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
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if (-not $engine) { throw "no OCR engine for $Language" }

$jobs = Get-Content -LiteralPath $InputJson -Raw -Encoding UTF8 | ConvertFrom-Json
$results = New-Object System.Collections.ArrayList
$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("ocr-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null

try {
  foreach ($job in $jobs) {
    $path = [string]$job
    $source = [System.Drawing.Bitmap]::FromFile($path)
    $work = Join-Path $temp ([System.IO.Path]::GetFileNameWithoutExtension($path) + '.png')
    try {
      $width = [int][Math]::Round($source.Width * $Scale)
      $height = [int][Math]::Round($source.Height * $Scale)
      $scaled = New-Object System.Drawing.Bitmap($width, $height)
      $graphics = [System.Drawing.Graphics]::FromImage($scaled)
      $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $graphics.DrawImage($source, 0, 0, $width, $height)
      $graphics.Dispose()
      $scaled.Save($work, [System.Drawing.Imaging.ImageFormat]::Png)
      $scaled.Dispose()
      $source.Dispose()

      $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($work)) ([Windows.Storage.StorageFile])
      $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
      $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $ocr = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

      $lines = New-Object System.Collections.ArrayList
      foreach ($line in $ocr.Lines) {
        $words = New-Object System.Collections.ArrayList
        foreach ($word in $line.Words) {
          $rect = $word.BoundingRect
          [void]$words.Add([ordered]@{
              text = $word.Text
              x    = [Math]::Round($rect.X / $Scale, 1)
              y    = [Math]::Round($rect.Y / $Scale, 1)
              w    = [Math]::Round($rect.Width / $Scale, 1)
              h    = [Math]::Round($rect.Height / $Scale, 1)
            })
        }
        [void]$lines.Add([ordered]@{ text = $line.Text; words = $words })
      }
      [void]$results.Add([ordered]@{ path = $path; lines = $lines; engine = $engine.RecognizerLanguage.LanguageTag })
      $stream.Dispose()
    } finally {
      if ($source) { $source.Dispose() }
    }
  }
} finally {
  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}

$json = $results | ConvertTo-Json -Depth 8 -Compress
[System.IO.File]::WriteAllText($OutputJson, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "ocr written: $OutputJson"
