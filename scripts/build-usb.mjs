import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(ROOT_DIR, 'build');
const RELEASE_DIR = path.join(ROOT_DIR, 'release');
const UNPACKED_DIR = path.join(RELEASE_DIR, 'win-unpacked');
const USB_OUT_DIR = path.join(RELEASE_DIR, 'WavyTradeJournal-USB');
const USB_APP_DIR = path.join(USB_OUT_DIR, 'app');
const USB_DATA_DIR = path.join(USB_OUT_DIR, 'data');

if (!fs.existsSync(UNPACKED_DIR)) {
  console.error(`Missing ${UNPACKED_DIR}. Run "npm run dist:win:dir" first.`);
  process.exit(1);
}

console.log(`Assembling Portable USB bundle in ${USB_OUT_DIR}...`);

fs.mkdirSync(USB_OUT_DIR, { recursive: true });
if (fs.existsSync(USB_APP_DIR)) {
  fs.rmSync(USB_APP_DIR, { recursive: true, force: true });
}
fs.cpSync(UNPACKED_DIR, USB_APP_DIR, { recursive: true });

// Copy purple USB icon into app\ for taskbar & Windows Search shortcut
const usbIconSrc = path.join(BUILD_DIR, 'usb-icon.ico');
if (fs.existsSync(usbIconSrc)) {
  fs.copyFileSync(usbIconSrc, path.join(USB_APP_DIR, 'usb-icon.ico'));
}

// Create starter data\ directory with portable.json marker (preserve existing data\ if re-running locally)
fs.mkdirSync(USB_DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(USB_DATA_DIR, 'uploads'), { recursive: true });
const markerPath = path.join(USB_DATA_DIR, 'portable.json');
if (!fs.existsSync(markerPath)) {
  const now = new Date().toISOString();
  fs.writeFileSync(
    markerPath,
    JSON.stringify(
      {
        version: 1,
        mode: 'portable',
        vaultId: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
      },
      null,
      2
    ),
    'utf8'
  );
}

// Relative-path launcher works on any USB drive letter (D:, E:, F:, etc.)
const batContent = [
  '@echo off',
  'start "" "%~dp0app\\Wavy Trade Journal.exe"',
  '',
].join('\r\n');
fs.writeFileSync(path.join(USB_OUT_DIR, 'Start Wavy Trade Journal.bat'), batContent, 'utf8');

// PowerShell installer for Start Menu / Windows Search shortcut ("Wavy Trade Journal (USB)")
const installShortcutPs1 = `param(
  [Parameter(Mandatory = $true)]
  [string]$UsbRoot
)

$ErrorActionPreference = 'Stop'

$resolvedUsbRoot = (Resolve-Path -LiteralPath $UsbRoot).Path.TrimEnd('\\')
$driveRoot = [System.IO.Path]::GetPathRoot($resolvedUsbRoot)
$relFolder = $resolvedUsbRoot.Substring($driveRoot.Length).Trim('\\')

$localDir = Join-Path $env:LOCALAPPDATA 'WavyTradeJournal'
New-Item -ItemType Directory -Path $localDir -Force | Out-Null

# Copy purple USB icon locally so Windows Search keeps the icon even when USB is unplugged
$srcIcon = Join-Path $resolvedUsbRoot 'app\\usb-icon.ico'
$dstIcon = Join-Path $localDir 'wtj-usb-icon.ico'
if (Test-Path -LiteralPath $srcIcon) {
  Copy-Item -LiteralPath $srcIcon -Destination $dstIcon -Force
}

# Build unique candidate relative folders to scan across any drive letter
$folderCandidates = New-Object System.Collections.Generic.List[string]
if ($relFolder) { $folderCandidates.Add($relFolder) }
foreach ($fallback in @('Wavy Trade Journal', 'WavyTradeJournal')) {
  if (-not $folderCandidates.Contains($fallback)) {
    $folderCandidates.Add($fallback)
  }
}

$candidatesLiteral = ($folderCandidates | ForEach-Object {
  "'" + ($_.Replace("'", "''")) + "'"
}) -join ', '

$launcherPath = Join-Path $localDir 'Launch-WavyTradeJournal-USB.ps1'
$launcherTemplate = @'
$folders = @(__FOLDERS__)
$drives = [System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady }
$orderedDrives = @(
  ($drives | Where-Object { $_.DriveType -eq 'Removable' })
  ($drives | Where-Object { $_.DriveType -eq 'Fixed' })
)

$foundUsbRoot = $null
$foundExe = $null
foreach ($drive in $orderedDrives) {
  if (-not $drive) { continue }
  foreach ($folder in $folders) {
    $rootCandidate = Join-Path $drive.RootDirectory.FullName $folder
    $exeCandidate = Join-Path $rootCandidate 'app\\Wavy Trade Journal.exe'
    if (Test-Path -LiteralPath $exeCandidate) {
      $foundUsbRoot = $rootCandidate
      $foundExe = $exeCandidate
      break
    }
  }
  if ($foundExe) { break }
}

if (-not $foundExe) {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show(
    'Wavy Trade Journal USB stick was not found. Please plug in your USB stick and try again.',
    'Wavy Trade Journal (USB)',
    'OK',
    'Information'
  ) | Out-Null
  exit 0
}

$usbAppDir = Join-Path $foundUsbRoot 'app'
$usbDataDir = Join-Path $foundUsbRoot 'data'
$ssdAppDir = Join-Path $env:LOCALAPPDATA 'WavyTradeJournal-PortableApp'
$ssdExe = Join-Path $ssdAppDir 'Wavy Trade Journal.exe'
$stampPath = Join-Path $ssdAppDir '.sync-stamp.txt'

function Get-AppStamp([string]$appDir) {
  $exe = Get-Item -LiteralPath (Join-Path $appDir 'Wavy Trade Journal.exe') -ErrorAction SilentlyContinue
  $asar = Get-Item -LiteralPath (Join-Path $appDir 'resources\\app.asar') -ErrorAction SilentlyContinue
  if (-not $exe -or -not $asar) { return '' }
  return "$($exe.Length):$($exe.LastWriteTimeUtc.Ticks)|$($asar.Length):$($asar.LastWriteTimeUtc.Ticks)"
}

$launchExe = $foundExe
try {
  $usbStamp = Get-AppStamp $usbAppDir
  $ssdStamp = if (Test-Path -LiteralPath $stampPath) { (Get-Content -LiteralPath $stampPath -Raw).Trim() } else { '' }

  if (-not (Test-Path -LiteralPath $ssdExe) -or ($usbStamp -and $usbStamp -ne $ssdStamp)) {
    New-Item -ItemType Directory -Path $ssdAppDir -Force | Out-Null
    & robocopy $usbAppDir $ssdAppDir /MIR /NFL /NDL /NJH /NJS /NC /NS /NP | Out-Null
    if ($LASTEXITCODE -lt 8 -and (Test-Path -LiteralPath $ssdExe)) {
      Set-Content -LiteralPath $stampPath -Value $usbStamp -Encoding UTF8 -NoNewline
      $launchExe = $ssdExe
    }
  } elseif (Test-Path -LiteralPath $ssdExe) {
    $launchExe = $ssdExe
  }
} catch {
  $launchExe = $foundExe
}

$env:WTJ_DATA_DIR = $usbDataDir
$env:WTJ_PORTABLE_MODE = '1'
Start-Process -FilePath $launchExe -WorkingDirectory (Split-Path -Parent $launchExe)
'@
$launcherScript = $launcherTemplate.Replace('__FOLDERS__', $candidatesLiteral)

Set-Content -LiteralPath $launcherPath -Value $launcherScript -Encoding UTF8

# Pre-warm the local SSD mirror of app\ now so the very first launch is instant
$usbAppSource = Join-Path $resolvedUsbRoot 'app'
$ssdAppDir = Join-Path $env:LOCALAPPDATA 'WavyTradeJournal-PortableApp'
Write-Host 'Caching app runtime to local SSD for fast startups...'
New-Item -ItemType Directory -Path $ssdAppDir -Force | Out-Null
& robocopy $usbAppSource $ssdAppDir /MIR /NFL /NDL /NJH /NJS /NC /NS /NP | Out-Null
if ($LASTEXITCODE -lt 8) {
  $exeItem = Get-Item -LiteralPath (Join-Path $usbAppSource 'Wavy Trade Journal.exe') -ErrorAction SilentlyContinue
  $asarItem = Get-Item -LiteralPath (Join-Path $usbAppSource 'resources\\app.asar') -ErrorAction SilentlyContinue
  if ($exeItem -and $asarItem) {
    $stampVal = "$($exeItem.Length):$($exeItem.LastWriteTimeUtc.Ticks)|$($asarItem.Length):$($asarItem.LastWriteTimeUtc.Ticks)"
    Set-Content -LiteralPath (Join-Path $ssdAppDir '.sync-stamp.txt') -Value $stampVal -Encoding UTF8 -NoNewline
  }
}

$startMenuDir = Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'
$shortcutPath = Join-Path $startMenuDir 'Wavy Trade Journal (USB).lnk'

$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($shortcutPath)
$shortcut.TargetPath = "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
$shortcut.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $launcherPath + '"'
$shortcut.WorkingDirectory = $localDir
$shortcut.WindowStyle = 7
$shortcut.Description = 'Launch Wavy Trade Journal from your Portable USB stick'
if (Test-Path -LiteralPath $dstIcon) {
  $shortcut.IconLocation = "$dstIcon,0"
}
$shortcut.Save()

Write-Host ''
Write-Host 'Installed Windows Search shortcut:' -ForegroundColor Green
Write-Host "  $shortcutPath"
Write-Host ''
Write-Host 'Press the Windows key and type "Wavy Trade Journal (USB)" to launch from any USB drive letter.'
`;

fs.writeFileSync(path.join(USB_APP_DIR, 'install-usb-shortcut.ps1'), installShortcutPs1, 'utf8');

const installShortcutBat = [
  '@echo off',
  'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0app\\install-usb-shortcut.ps1" -UsbRoot "%~dp0."',
  'echo.',
  'pause',
  '',
].join('\r\n');
fs.writeFileSync(
  path.join(USB_OUT_DIR, 'Install Windows Search Shortcut.bat'),
  installShortcutBat,
  'utf8'
);

const readmeContent = [
  'Wavy Trade Journal — Portable USB Edition',
  '=========================================',
  '',
  '1. Copy this entire folder onto your USB stick (e.g. D:\\Wavy Trade Journal).',
  '2. Optional (Recommended): Double-click "Install Windows Search Shortcut.bat" ONCE on each PC',
  '   to add "Wavy Trade Journal (USB)" (purple icon) to Windows Search & Start Menu.',
  '   It automatically finds your USB stick on any drive letter (D:, E:, F:, etc.).',
  '3. To migrate your existing trades & IBKR Flex token from PC #1 without logging into IBKR:',
  '   - Open your existing Wavy Trade Journal on PC #1.',
  '   - Go to Settings -> Backups & Data -> "Export Journal & IBKR Token to USB".',
  '   - Select your USB folder and pick a passphrase.',
  '4. Launch via Windows Search ("Wavy Trade Journal (USB)") or "Start Wavy Trade Journal.bat".',
  '   - Enter your passphrase ONCE in Settings -> IBKR Sync on each PC to enable silent auto-unlock.',
  '5. When you close the app, an automatic backup is saved to:',
  '   %USERPROFILE%\\Documents\\WavyTradeJournal-Backups\\',
  '   Wait 1-2 seconds after closing before unplugging the USB stick.',
  '6. To update the app later, replace only the app\\ folder — leave data\\ untouched.',
  '',
].join('\r\n');
fs.writeFileSync(path.join(USB_OUT_DIR, 'README-USB.txt'), readmeContent, 'utf8');

console.log('Portable USB bundle ready:');
console.log(`  ${USB_OUT_DIR}`);
console.log('  ├── Start Wavy Trade Journal.bat');
console.log('  ├── Install Windows Search Shortcut.bat');
console.log('  ├── app\\Wavy Trade Journal.exe');
console.log('  └── data\\portable.json');
