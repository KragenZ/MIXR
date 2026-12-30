@echo off
setlocal
title MIXR Installer

set "MODE=%~1"
if "%MODE%"=="" set "MODE=Install"

set "SCRIPT_DIR=%~dp0"
if exist "%SCRIPT_DIR%mixr-setup.ps1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%mixr-setup.ps1" -Mode "%MODE%"
  goto :done
)

rem Standalone fallback when install-mixr.bat is shared by itself
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; " ^
  "$mode='%MODE%'; $url='https://raw.githubusercontent.com/KragenZ/MIXR/main/mixr.js'; " ^
  "$extDir=Join-Path $env:APPDATA 'spicetify\Extensions'; $extPath=Join-Path $extDir 'mixr.js'; " ^
  "$find={ $c=Get-Command spicetify -EA SilentlyContinue; if($c){$c.Source} elseif(Test-Path \"$env:LOCALAPPDATA\spicetify\spicetify.exe\"){\"$env:LOCALAPPDATA\spicetify\spicetify.exe\"} }; " ^
  "if($mode -ieq 'Uninstall'){ $sp=& $find; if($sp){ & $sp config extensions mixr.js- }; if(Test-Path $extPath){ Remove-Item -Force $extPath }; if($sp){ & $sp apply }; Write-Host '[MIXR] Uninstalled.' -ForegroundColor Cyan; exit 0 }; " ^
  "$hasDesk=(Test-Path \"$env:APPDATA\Spotify\Spotify.exe\") -or (Test-Path \"$env:LOCALAPPDATA\Spotify\Spotify.exe\"); " ^
  "$hasStore=[bool](Get-AppxPackage -Name '*SpotifyAB.SpotifyMusic*' -EA SilentlyContinue); " ^
  "if($hasStore -and -not $hasDesk){ Write-Host '[MIXR] WARNING: Microsoft Store Spotify detected. Install Spotify Desktop from https://www.spotify.com/download/windows/' -ForegroundColor Yellow; exit 1 }; " ^
  "if(-not $hasDesk){ Write-Host '[MIXR] WARNING: Spotify Desktop not found. Install it from https://www.spotify.com/download/windows/' -ForegroundColor Yellow; exit 1 }; " ^
  "$sp=& $find; " ^
  "if(-not $sp){ Write-Host '[MIXR] Installing Spicetify...' -ForegroundColor Cyan; iex (Invoke-RestMethod 'https://raw.githubusercontent.com/spicetify/cli/main/install.ps1' -UseBasicParsing); $env:Path=\"$env:LOCALAPPDATA\spicetify;\"+[Environment]::GetEnvironmentVariable('Path','User')+';'+[Environment]::GetEnvironmentVariable('Path','Machine'); $sp=& $find }; " ^
  "if(-not $sp){ throw 'spicetify.exe not found after install.' }; " ^
  "New-Item -ItemType Directory -Force -Path $extDir | Out-Null; " ^
  "Write-Host '[MIXR] Downloading published mixr.js from GitHub...' -ForegroundColor Cyan; " ^
  "Invoke-WebRequest -Uri $url -OutFile $extPath -UseBasicParsing; " ^
  "& $sp config extensions mixr.js; " ^
  "if(-not (Test-Path \"$env:APPDATA\spicetify\config-xpui.ini\")){ & $sp backup apply } else { & $sp apply; if($LASTEXITCODE -ne 0){ & $sp backup apply } }; " ^
  "Write-Host '[MIXR] Done. Press Ctrl+Alt+M inside Spotify to toggle auto-mix.' -ForegroundColor Cyan"

:done
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if not "%EXIT_CODE%"=="0" (
  echo MIXR setup exited with error code %EXIT_CODE%.
) else (
  echo Finished successfully.
)
pause
exit /b %EXIT_CODE%
