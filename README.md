# MIXR

Single-file Spicetify extension for Spotify Desktop.

## Quick Install (Windows)

One-line PowerShell install (installs Spicetify if missing, downloads `mixr.js`, and applies):

```powershell
irm https://raw.githubusercontent.com/KragenZ/MIXR/main/installer/mixr-setup.ps1 | iex
```

Or download and double-click [install-mixr.bat](https://raw.githubusercontent.com/KragenZ/MIXR/main/installer/install-mixr.bat) ([installer/install-mixr.bat](installer/install-mixr.bat)).

Repair or uninstall anytime with `mixr-setup.ps1`:

```powershell
.\installer\mixr-setup.ps1 -Mode Repair
.\installer\mixr-setup.ps1 -Mode Uninstall
```

## What it does

- **Native transitions**: Hooks Spotify's `PlaylistMixingAPI` / `TRANSITION_SIGNAL` on desktop to trigger two-stream overlapping transitions without touching Spotify's master volume slider. Supports half-time/double-time BPM matching (e.g. 70/140 BPM) and an optional **Beat-match only** filter.
- **Overlay**: On-demand stacked-cover modal (`Now` / `Settings` / `Recent`) opened from the playbar button or `window.MIXR.openPanel()`, plus lightweight toast notifications. No sidebar dock or track-list DOM injection.
- **Playlist order optimizer**: Adds **MIXR - Optimize Order** to the playlist context menu. Reorders tracks using Camelot key proximity, half/double-time BPM steps, and a two-wave energy curve, then saves the result to a new playlist (`MIXR - [Name]`).

## Requirements

- Windows
- Spotify Desktop (Premium required for native `PlaylistMixingAPI` transitions)
- Spicetify v2.46.7+

## Install

```powershell
.\deploy.ps1
```

Copies `mixr.js` to `%APPDATA%\spicetify\Extensions`, registers it in Spicetify config, and runs `spicetify apply`.

Manual install:

```bash
spicetify config extensions mixr.js
spicetify apply
```

## Usage

- `Ctrl+Alt+M` — toggle auto-mix on/off
- Playbar **MIXR** button (or `window.MIXR.openPanel()`) — open the `Now` / `Settings` / `Recent` overlay
- Right-click playlist → **MIXR - Optimize Order** — generate an ordered copy (`MIXR - [Name]`)

## Tests

Unit tests cover the Camelot wheel helpers, half/double-time BPM proximity, and playlist order scoring using Node's built-in test runner:

```bash
node --test tests/optimizer.test.js
```

## Assets

Screenshots and demos go in `assets/` (reserved for future captures).

## Limitations

- No custom master-volume (`setVolume`) crossfade. All overlapping transitions rely on Spotify's native transition support; track pairs without a native recipe play through normally.

## Uninstall

```bash
spicetify config extensions mixr.js-
spicetify apply
```

## License

[MIT](LICENSE)
