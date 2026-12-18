# FlixID

Chrome extension (Manifest V3) that captures tab audio and matches it against FlixerDB's Shazam-style audio fingerprints (`POST /v1/flixid/match`).

## Load Unpacked in Chrome

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select this directory (`flixer-flixid`).
3. Sign in on [db.flixer.dev](https://db.flixer.dev) (session syncs automatically to the extension).
4. Open any tab playing music, click the **FlixID** extension icon, and click **Identify Tab Audio**.
