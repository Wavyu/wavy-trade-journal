# Wavy Trade Journal (WTJ) — Sharing & Auto-Update Guide

Your **Wavy Trade Journal (WTJ)** desktop app keeps **app code** completely separate from **personal journal data**:
- **App install folder (what friends get):** `%LOCALAPPDATA%\Programs\Wavy Trade Journal` — contains zero trades, zero screenshots, and zero IBKR credentials.
- **Personal data vault (local to each PC):** `%LOCALAPPDATA%\WavyTradeJournal` — holds `journal.db`, `uploads/`, and `ibkr-flex.json` (with your IBKR Flex token encrypted via **Windows DPAPI**).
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
   npm.cmd version patch
   git push --follow-tags
   ```
   GitHub Actions (`.github/workflows/release.yml`) automatically builds `Wavy-Trade-Journal-Setup-<version>.exe` and `latest.yml` and publishes them to GitHub Releases.
4. The next time your friends open **Wavy Trade Journal**, it downloads the update silently in the background and shows **"Update vX.Y.Z Ready · Restart"** in the top bar. Clicking it replaces the app in place and relaunches immediately.
