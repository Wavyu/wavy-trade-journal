import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(ROOT_DIR, 'build');

fs.mkdirSync(BUILD_DIR, { recursive: true });

function buildIcoFromPngs(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  const dirSize = 16 * entries.length;
  let offset = 6 + dirSize;
  const dirBuffers = [];
  const dataBuffers = [];

  for (const { size, png } of entries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    dirBuffers.push(entry);
    dataBuffers.push(png);
  }

  return Buffer.concat([header, ...dirBuffers, ...dataBuffers]);
}

const isDevVariant = process.argv.includes('--dev');
const isUsbVariant = process.argv.includes('--usb');
const outBaseName = isDevVariant ? 'dev-icon' : isUsbVariant ? 'usb-icon' : 'icon';
const variantLabel = isDevVariant ? 'DEV ' : isUsbVariant ? 'USB ' : '';

const palette = isDevVariant
  ? {
      bgTop: '255, 36, 26, 54',      // Deep Indigo-Plum (#241A36)
      bgBottom: '255, 13, 10, 20',   // Deep Void Indigo (#0D0A14)
      border: '215, 255, 159, 10',   // Vibrant Amber (#FF9F0A)
      accent: '255, 255, 159, 10',   // Vibrant Amber (#FF9F0A)
      textShiftY: -68.0,
      pillText: 'DEV',
    }
  : isUsbVariant
  ? {
      bgTop: '255, 42, 22, 72',      // Deep Royal Violet (#2A1648)
      bgBottom: '255, 14, 8, 26',    // Deep Obsidian Purple (#0E081A)
      border: '220, 191, 90, 242',   // Vibrant Amethyst (#BF5AF2)
      accent: '255, 191, 90, 242',   // Vibrant Amethyst (#BF5AF2)
      textShiftY: -68.0,
      pillText: 'USB',
    }
  : {
      bgTop: '255, 28, 29, 36',      // Obsidian (#1C1D24)
      bgBottom: '255, 10, 10, 13',   // Near-black (#0A0A0D)
      border: '145, 48, 209, 88',    // Emerald (#30D158)
      accent: '255, 48, 209, 88',    // Emerald (#30D158)
      textShiftY: -4.0,
      pillText: '',
    };

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtj-icon-'));
const masterPngPath = path.join(tmpDir, 'master-1024.png');
const psSingleQuote = (str) => `'${String(str).replace(/'/g, "''")}'`;

const psScript = `
Add-Type -AssemblyName System.Drawing

function New-RoundedRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

$S = 1024
$bmp = New-Object System.Drawing.Bitmap($S, $S, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::Transparent)

$pad = 48.0
$box = $S - ($pad * 2.0)
$rad = 216.0
$rectPath = New-RoundedRectPath $pad $pad $box $box $rad

# Vertical gradient fill
$bgRect = New-Object System.Drawing.RectangleF($pad, $pad, $box, $box)
$bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  $bgRect,
  [System.Drawing.Color]::FromArgb(${palette.bgTop}),
  [System.Drawing.Color]::FromArgb(${palette.bgBottom}),
  [System.Drawing.Drawing2D.LinearGradientMode]::Vertical
)
$g.FillPath($bgBrush, $rectPath)

# Subtle top glass sheen inside rounded rect
$g.SetClip($rectPath)
$sheenRect = New-Object System.Drawing.RectangleF($pad, $pad, $box, $box * 0.42)
$sheenBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  $sheenRect,
  [System.Drawing.Color]::FromArgb(34, 255, 255, 255),
  [System.Drawing.Color]::FromArgb(0, 255, 255, 255),
  [System.Drawing.Drawing2D.LinearGradientMode]::Vertical
)
$g.FillRectangle($sheenBrush, $sheenRect)
$g.ResetClip()

# Accent border
$borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(${palette.border}), 20.0)
$g.DrawPath($borderPen, $rectPath)

# Subtle inner top highlight line
$innerPath = New-RoundedRectPath ($pad + 12.0) ($pad + 12.0) ($box - 24.0) ($box - 24.0) ($rad - 10.0)
$topHighlightPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(34, 255, 255, 255), 5.0)
$g.DrawPath($topHighlightPen, $innerPath)

# Bold WTJ monogram: WT in #F5F5F7 + J in accent color
$fontFamily = New-Object System.Drawing.FontFamily("Segoe UI")
$font = New-Object System.Drawing.Font($fontFamily, ${palette.pillText ? '276.0' : '292.0'}, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$fmt = [System.Drawing.StringFormat]::GenericTypographic
$fmt.FormatFlags = [System.Drawing.StringFormatFlags]::MeasureTrailingSpaces

$wtSize = $g.MeasureString("WT", $font, 2000, $fmt)
$jSize = $g.MeasureString("J", $font, 2000, $fmt)
$gap = 8.0
$totalW = $wtSize.Width + $gap + $jSize.Width
$startX = ($S - $totalW) / 2.0 - 8.0
$textY = ($S - $wtSize.Height) / 2.0 + (${palette.textShiftY})

$whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 245, 245, 247))
$accentBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(${palette.accent}))

$g.DrawString("WT", $font, $whiteBrush, [float]$startX, [float]$textY, $fmt)
$g.DrawString("J", $font, $accentBrush, [float]($startX + $wtSize.Width + $gap), [float]$textY, $fmt)

${
  palette.pillText
    ? `
# High-contrast pill badge at bottom
$pillW = 420.0
$pillH = 148.0
$pillX = ($S - $pillW) / 2.0
$pillY = 724.0
$pillPath = New-RoundedRectPath $pillX $pillY $pillW $pillH 74.0
$g.FillPath($accentBrush, $pillPath)

$pillFont = New-Object System.Drawing.Font($fontFamily, 96.0, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$pillSize = $g.MeasureString("${palette.pillText}", $pillFont, 2000, $fmt)
$pillTextX = $pillX + ($pillW - $pillSize.Width) / 2.0 - 4.0
$pillTextY = $pillY + ($pillH - $pillSize.Height) / 2.0 - 2.0
$darkTextBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 14, 8, 26))
$g.DrawString("${palette.pillText}", $pillFont, $darkTextBrush, [float]$pillTextX, [float]$pillTextY, $fmt)
`
    : ''
}

$bmp.Save(${psSingleQuote(masterPngPath)}, [System.Drawing.Imaging.ImageFormat]::Png)

$sizes = @(16, 32, 48, 64, 128, 256)
foreach ($sz in $sizes) {
  $outBmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $og = [System.Drawing.Graphics]::FromImage($outBmp)
  $og.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $og.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $og.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $og.Clear([System.Drawing.Color]::Transparent)
  $og.DrawImage($bmp, 0, 0, $sz, $sz)
  $outPath = Join-Path ${psSingleQuote(tmpDir)} ("icon-" + $sz + ".png")
  $outBmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $og.Dispose()
  $outBmp.Dispose()
}

$g.Dispose()
$bmp.Dispose()
`;

try {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    stdio: 'pipe',
  });

  const sizes = [16, 32, 48, 64, 128, 256];
  const pngEntries = sizes.map((size) => ({
    size,
    png: fs.readFileSync(path.join(tmpDir, `icon-${size}.png`)),
  }));

  const mainPng = fs.readFileSync(masterPngPath);
  const icoBuf = buildIcoFromPngs(pngEntries);

  fs.writeFileSync(path.join(BUILD_DIR, `${outBaseName}.png`), mainPng);
  fs.writeFileSync(path.join(BUILD_DIR, `${outBaseName}.ico`), icoBuf);

  console.log(`Generated WTJ ${variantLabel}badge ${outBaseName}.png (1024x1024, ${mainPng.length} bytes) and ${outBaseName}.ico (${icoBuf.length} bytes)`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
