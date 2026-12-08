# Changelog — homebridge-milight-remote

## [2.2.0] - 2026-12-08

### Added & Fixed
- **HAP Characteristic Listener Safety (`-70410` Fix) & Hub Group Light Exposure:** Preserved Apple HomeKit / Alexa HAP characteristic handlers without stripping internal listeners and deduplicated periodic sync logs.
- **Built-In Remote Doctor & Pairing Cockpit + `简体中文` Sync:** Synced `remote_studio.js` across Config UI X and Smart-Twin with `mlrs_ui_lang_v1` instant EN / Simplified Chinese toggling and dual-faceplate RF diagnostics.
