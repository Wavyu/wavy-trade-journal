# Wavy Trade Journal (WTJ) — Sharing & Auto-Update Guide

Your **Wavy Trade Journal (WTJ)** desktop app keeps **app code** completely separate from **personal journal data**:
- **App install folder (what friends get):**
  - Windows: `%LOCALAPPDATA%\Programs\Wavy Trade Journal`
  - macOS: `/Applications/Wavy Trade Journal.app`
  - Contains zero trades, zero screenshots, and zero IBKR credentials.
- **Personal data vault (local to each computer):**
  - Windows: `%LOCALAPPDATA%\WavyTradeJournal` (IBKR Flex token encrypted via **Windows DPAPI**)
  - macOS: `~/Library/Application Support/WavyTradeJournal` (IBKR Flex token encrypted via **macOS Keychain**)
  - Holds `journal.db`, `uploads/`, and `ibkr-flex.json`.
- Your existing journal data is safely preserved when you update, and friends always start on a clean blank journal with an optional "Load Sample Trades" button.

---

## Option A: Send the Installer Directly to Friends Right Now

1. Build the Windows installer locally:
   ```powershell
   npm.cmd run dist:win
   ```
2. Share the generated file `release\Wavy-Trade-Journal-Setup-1.0.0.exe` (via Google Drive, Discord, email, etc.).
3. Your friend double-clicks the `.exe`. It installs in one click (no Node.js needed, no UAC admin prompt) and adds Desktop + Start Menu shortcuts.
   - **First-run Windows SmartScreen note:** Because the installer is not signed with a paid certificate, Windows may show *"Windows protected your PC"*. Tell friends to click **More info → Run anyway**.

---

## Option B: Enable Free One-Click In-Place Auto-Updates (GitHub Releases)

Using `electron-updater` + `oneClick: true` NSIS installer, updates **replace the existing version in place** — friends never pile up multiple old versions on their PC, and their journal data is never touched.

1. Repository: `https://github.com/Wavyu/wavy-trade-journal` (already configured in `package.json` under `"build" -> "publish"`):
   ```json
   "publish": [
     {
       "provider": "github",
       "owner": "Wavyu",
       "repo": "wavy-trade-journal"
     }
   ]
   ```
   Friends can download the latest release anytime from:
   `https://github.com/Wavyu/wavy-trade-journal/releases/latest`
2. Push your code and initial `v1.0.0` tag to GitHub:
   ```powershell
   git add .
   git commit -m "Initial Wavy Trade Journal release"
   git branch -M main
   git push -u origin main
   git tag v1.0.0
   git push origin v1.0.0
   ```
3. Whenever you want to ship an update to friends:
   ```powershell
   npm version patch
   git push --follow-tags
   ```
   GitHub Actions (`.github/workflows/release.yml`) automatically builds **both Windows and macOS** installers in parallel and attaches them to a single GitHub Release:
   - **Windows:** `Wavy-Trade-Journal-Setup-<version>.exe` + `latest.yml`
   - **macOS (Apple Silicon M1/M2/M3/M4):** `Wavy-Trade-Journal-<version>-arm64.dmg`
   - **macOS (Intel):** `Wavy-Trade-Journal-<version>-x64.dmg`
   - Plus `latest-mac.yml` for macOS update checks.
4. **Updating:**
   - **Windows:** Downloads silently in the background and shows **"Update vX.Y.Z Ready · Restart"** in the top bar. Clicking it replaces the app in place and relaunches immediately.
   - **macOS (unsigned build):** Checks GitHub Releases automatically and shows **"Update vX.Y.Z Available"** in the top bar / Settings. Clicking it opens the latest GitHub Release to drag the new `.app` into `/Applications` (your journal in `~/Library/Application Support/WavyTradeJournal` stays untouched).

---

## macOS Installation & First-Launch Notes

1. Download the `.dmg` for your Mac from `https://github.com/Wavyu/wavy-trade-journal/releases/latest`:
   - **Apple Silicon (M1 / M2 / M3 / M4):** `Wavy-Trade-Journal-<version>-arm64.dmg`
   - **Intel Mac:** `Wavy-Trade-Journal-<version>-x64.dmg`
2. Open the `.dmg` and drag **Wavy Trade Journal** into your **Applications** folder.
3. **First-run macOS Gatekeeper note (unsigned builds):** Because the macOS app is not signed with a paid Apple Developer ID certificate, macOS may say *"Wavy Trade Journal is damaged and can't be opened"* or *"unidentified developer"*. Run this once in Terminal after moving it to Applications:
   ```bash
   xattr -cr "/Applications/Wavy Trade Journal.app"
   ```
   Then open **Wavy Trade Journal** normally from Applications or Spotlight.
4. **Building locally on a Mac (optional):**
   ```bash
   npm install
   npm --prefix client install
   npm run dist:mac
   ```

---

## Option C: Portable USB Stick Edition (Switch Between 2 PCs + Auto-Backups)

Run **Wavy Trade Journal** directly off a USB stick with fast startup, zero PC install, and automatic local backups to whichever PC you close the app on:

1. **Build the Portable USB bundle:**
   ```powershell
   npm.cmd run dist:win:usb
   ```
   This creates `release\WavyTradeJournal-USB\` with a clean root layout:
   ```text
   WavyTradeJournal\
   ├── Start Wavy Trade Journal.bat   (relative launcher — works on any drive letter)
   ├── app\                           (Electron runtime — safe to replace on updates)
   └── data\                          (journal.db, uploads\, ibkr-flex.json, ui-preferences.json, portable.json)
   ```
2. **Copy `release\WavyTradeJournal-USB\` onto your USB stick** (e.g. `E:\WavyTradeJournal\`).
3. **Migrate your existing trades & IBKR Flex token (without logging into IBKR):**
   - Open Wavy Trade Journal on your main PC → **Settings → Backups & Data → Move to Portable USB Stick → Export Journal & IBKR Token to USB...**
   - Pick `E:\WavyTradeJournal` and choose a USB passphrase (4+ chars). Your existing Windows DPAPI token is decrypted in memory and re-encrypted with portable AES-256-GCM + scrypt.
4. **Launch on PC #1 & PC #2:**
   - Double-click `Start Wavy Trade Journal.bat`.
   - In **Settings → IBKR Sync**, enter your USB passphrase **once** on each PC (with *"Remember on this PC"* checked). Each PC caches a DPAPI-protected unlock key locally, so subsequent launches have zero prompts while the USB stick stays encrypted if lost.
5. **Automatic on-close PC backups & recovery:**
   - Every time you close the app, an incremental mirror (`latest-mirror\`) and rolling `.wtj.ndjson` snapshot (`snapshots\`, default 15 kept) are saved to `%USERPROFILE%\Documents\WavyTradeJournal-Backups\`.
   - Wait 1–2 seconds after closing before ejecting the USB stick.
   - If you ever lose the USB stick, copy `Documents\WavyTradeJournal-Backups\latest-mirror\` onto a new USB stick as `data\` (or import any `.wtj.ndjson` from `snapshots\`).
6. **Updating the USB app later:**
   - Run `npm.cmd run dist:win:usb` and replace only `<USB>\WavyTradeJournal\app\` — leave `data\` untouched.
