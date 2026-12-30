# Copies mixr.js to %APPDATA%\spicetify\Extensions, enables it in Spicetify, and applies the config.
$ErrorActionPreference = "Stop"

$spicetify = (Get-Command spicetify -ErrorAction SilentlyContinue).Source
if (-not $spicetify) {
  $fallback = Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"
  if (Test-Path $fallback) {
    $spicetify = $fallback
  } else {
    Write-Error "Spicetify CLI not found. Install it from https://spicetify.app/docs/getting-started"
    exit 1
  }
}

$source = Join-Path $PSScriptRoot "mixr.js"
if (-not (Test-Path $source)) {
  Write-Error "mixr.js not found at $source"
  exit 1
}

$dest = Join-Path $env:APPDATA "spicetify\Extensions"
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item -Force $source $dest

$enabled = (& $spicetify config extensions) -split '\|'
if ($enabled -notcontains "mixr.js") {
  & $spicetify config extensions mixr.js
}

& $spicetify apply
