param(
  [ValidateSet("Install", "Repair", "Uninstall")]
  [string]$Mode = "Install"
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$MixrUrl = "https://raw.githubusercontent.com/KragenZ/MIXR/main/mixr.js"
$ExtDir = Join-Path $env:APPDATA "spicetify\Extensions"
$ExtPath = Join-Path $ExtDir "mixr.js"

function Write-Step([string]$Msg) {
  Write-Host "[MIXR] $Msg" -ForegroundColor Cyan
}

function Write-WarnMsg([string]$Msg) {
  Write-Host "[MIXR] WARNING: $Msg" -ForegroundColor Yellow
}

function Refresh-SessionPath {
  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $spicetifyDir = Join-Path $env:LOCALAPPDATA "spicetify"
  $parts = @($spicetifyDir, $userPath, $machinePath) | Where-Object { $_ }
  $env:Path = ($parts -join ";")
}

function Find-Spicetify {
  $cmd = Get-Command spicetify -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $fallback = Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"
  if (Test-Path $fallback) { return $fallback }
  return $null
}

function Test-SpotifyDesktop {
  $desktopPaths = @(
    (Join-Path $env:APPDATA "Spotify\Spotify.exe"),
    (Join-Path $env:LOCALAPPDATA "Spotify\Spotify.exe")
  )
  $hasDesktop = $false
  foreach ($p in $desktopPaths) {
    if (Test-Path $p) { $hasDesktop = $true; break }
  }

  $hasStore = $false
  try {
    $pkg = Get-AppxPackage -Name "*SpotifyAB.SpotifyMusic*" -ErrorAction SilentlyContinue
    if ($pkg) { $hasStore = $true }
  } catch {}

  if ($hasStore -and -not $hasDesktop) {
    Write-WarnMsg "Microsoft Store Spotify was detected, but Spicetify requires the standard Spotify Desktop installer."
    Write-WarnMsg "Uninstall the Store version and install Spotify Desktop from https://www.spotify.com/download/windows/ before continuing."
    throw "Spotify Desktop installation not found (Microsoft Store edition is unsupported by Spicetify)."
  }
  if ($hasStore -and $hasDesktop) {
    Write-WarnMsg "Microsoft Store Spotify is also installed alongside Spotify Desktop. Make sure you launch the Desktop version."
  }
  if (-not $hasDesktop) {
    Write-WarnMsg "Spotify Desktop was not found in %APPDATA%\Spotify or %LOCALAPPDATA%\Spotify."
    Write-WarnMsg "Install Spotify Desktop from https://www.spotify.com/download/windows/ and launch it once, then re-run this installer."
    throw "Spotify Desktop not found."
  }
}

function Ensure-Spicetify {
  $exe = Find-Spicetify
  if ($exe) { return $exe }

  Write-Step "Spicetify CLI not found. Installing via official Spicetify script..."
  $script = Invoke-RestMethod -Uri "https://raw.githubusercontent.com/spicetify/cli/main/install.ps1" -UseBasicParsing
  Invoke-Expression $script
  Refresh-SessionPath

  $exe = Find-Spicetify
  if (-not $exe) {
    throw "Spicetify installation completed, but spicetify.exe was not found in PATH or $env:LOCALAPPDATA\spicetify."
  }
  return $exe
}

function Invoke-SpicetifyApply([string]$SpicetifyExe) {
  $configPath = Join-Path $env:APPDATA "spicetify\config-xpui.ini"
  if (-not (Test-Path $configPath)) {
    Write-Step "Initializing Spicetify backup and applying..."
    & $SpicetifyExe backup apply
  } else {
    Write-Step "Applying Spicetify configuration..."
    & $SpicetifyExe apply
    if ($LASTEXITCODE -ne 0) {
      Write-Step "Retrying with spicetify backup apply..."
      & $SpicetifyExe backup apply
    }
  }
  if ($LASTEXITCODE -ne 0) {
    throw "spicetify apply failed with exit code $LASTEXITCODE."
  }
}

if ($Mode -eq "Uninstall") {
  Write-Step "Uninstalling MIXR..."
  $spicetify = Find-Spicetify
  if ($spicetify) {
    & $spicetify config extensions mixr.js-
  } else {
    Write-WarnMsg "Spicetify CLI not found; skipping config update."
  }

  if (Test-Path $ExtPath) {
    Remove-Item -Force $ExtPath
    Write-Step "Removed $ExtPath"
  }

  if ($spicetify) {
    & $spicetify apply
  }
  Write-Step "MIXR uninstalled."
  exit 0
}

# Install or Repair
Write-Step "Starting MIXR ($Mode)..."
Test-SpotifyDesktop
$spicetify = Ensure-Spicetify

New-Item -ItemType Directory -Force -Path $ExtDir | Out-Null
Write-Step "Downloading published mixr.js from GitHub..."
Invoke-WebRequest -Uri $MixrUrl -OutFile $ExtPath -UseBasicParsing

if (-not (Test-Path $ExtPath) -or (Get-Item $ExtPath).Length -lt 1024) {
  throw "Downloaded mixr.js looks invalid or empty."
}

Write-Step "Enabling mixr.js in Spicetify..."
& $spicetify config extensions mixr.js
if ($LASTEXITCODE -ne 0) {
  throw "spicetify config extensions mixr.js failed with exit code $LASTEXITCODE."
}

Invoke-SpicetifyApply -SpicetifyExe $spicetify
Write-Step "MIXR ($Mode) complete. Press Ctrl+Alt+M inside Spotify to toggle auto-mix."
