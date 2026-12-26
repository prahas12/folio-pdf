param(
  [Parameter(Mandatory=$true)][string]$ImagePath,
  [string]$LanguageTag = "en-US"
)

$ErrorActionPreference = "Stop"

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  [void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
  [void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  [void][Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType=WindowsRuntime]
  [void][Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

  function Await-WinRT($AsyncOp, $Type) {
    $task = $asTaskGeneric.MakeGenericMethod($Type).Invoke($null, @($AsyncOp))
    $task.Wait()
    return $task.Result
  }

  $fullPath = (Resolve-Path -LiteralPath $ImagePath).Path
  $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($fullPath)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

  $engine = $null
  if ($LanguageTag) {
    $lang = New-Object Windows.Globalization.Language($LanguageTag)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    }
  }
  if ($null -eq $engine) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
  if ($null -eq $engine) {
    throw "No compatible Windows OCR language recognizer available."
  }

  $ocrResult = Await-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

  $words = New-Object System.Collections.Generic.List[object]
  foreach ($line in $ocrResult.Lines) {
    foreach ($word in $line.Words) {
      $r = $word.BoundingRect
      $words.Add(@{
        text = [string]$word.Text
        x = [double]$r.X
        y = [double]$r.Y
        w = [double]$r.Width
        h = [double]$r.Height
      })
    }
  }

  $payload = @{
    ok = $true
    language = [string]$engine.RecognizerLanguage.LanguageTag
    width = [int]$bitmap.PixelWidth
    height = [int]$bitmap.PixelHeight
    text = [string]$ocrResult.Text
    words = $words
  }
  $stream.Dispose()
  $payload | ConvertTo-Json -Depth 5 -Compress
} catch {
  $err = @{
    ok = $false
    error = $_.Exception.Message
  }
  $err | ConvertTo-Json -Compress
  exit 1
}
