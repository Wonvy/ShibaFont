import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const masterIconPath = path.join(rootDir, "app-icon.png");
const installerDir = path.join(rootDir, "src-tauri", "installer");
const docsDir = path.join(rootDir, "docs");
const publicDir = path.join(rootDir, "public");

fs.mkdirSync(installerDir, { recursive: true });
fs.mkdirSync(docsDir, { recursive: true });
fs.mkdirSync(publicDir, { recursive: true });

if (!fs.existsSync(masterIconPath)) {
  throw new Error(`Missing master icon: ${masterIconPath}`);
}

/**
 * Use Windows System.Drawing via PowerShell to produce high-quality bicubic
 * resized PNGs (public/favicon.png, docs/logo.png) and return raw RGBA byte
 * arrays for compositing onto 24-bit installer BMPs.
 */
function renderResizedAssets() {
  const faviconOut = path.join(publicDir, "favicon.png");
  const logoOut = path.join(docsDir, "logo.png");

  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Bitmap]::FromFile('${masterIconPath.replace(/'/g, "''")}')
function Resize-Bitmap([System.Drawing.Bitmap]$img, [int]$w, [int]$h) {
  $dst = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($dst)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $ia = New-Object System.Drawing.Imaging.ImageAttributes
  $ia.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $destRect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
  $g.DrawImage($img, $destRect, 0, 0, $img.Width, $img.Height, [System.Drawing.GraphicsUnit]::Pixel, $ia)
  $ia.Dispose()
  $g.Dispose()
  return $dst
}
function Get-RgbaBase64([System.Drawing.Bitmap]$bmp) {
  $rect = New-Object System.Drawing.Rectangle(0, 0, $bmp.Width, $bmp.Height)
  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $len = $bmp.Width * $bmp.Height * 4
  $buf = New-Object byte[] $len
  $stride = [Math]::Abs($data.Stride)
  for ($y = 0; $y -lt $bmp.Height; $y++) {
    $ptr = [IntPtr]($data.Scan0.ToInt64() + $y * $data.Stride)
    [System.Runtime.InteropServices.Marshal]::Copy($ptr, $buf, $y * $bmp.Width * 4, $bmp.Width * 4)
  }
  $bmp.UnlockBits($data)
  # Convert BGRA (System.Drawing Format32bppArgb in little-endian memory) -> RGBA
  for ($i = 0; $i -lt $len; $i += 4) {
    $b = $buf[$i]
    $buf[$i] = $buf[$i + 2]
    $buf[$i + 2] = $b
  }
  return [Convert]::ToBase64String($buf)
}

$fav = Resize-Bitmap $src 128 128
$fav.Save('${faviconOut.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$fav.Dispose()

$logo = Resize-Bitmap $src 256 256
$logo.Save('${logoOut.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$logo.Dispose()

$side = Resize-Bitmap $src 116 116
$sideB64 = Get-RgbaBase64 $side
$side.Dispose()

$hdr = Resize-Bitmap $src 44 44
$hdrB64 = Get-RgbaBase64 $hdr
$hdr.Dispose()

$src.Dispose()
@{ sidebar = $sideB64; header = $hdrB64 } | ConvertTo-Json -Compress
`;

  const raw = execFileSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", psScript],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
  );
  const parsed = JSON.parse(raw.trim());
  return {
    sidebarSprite: { width: 116, height: 116, rgba: Buffer.from(parsed.sidebar, "base64") },
    headerSprite: { width: 44, height: 44, rgba: Buffer.from(parsed.header, "base64") },
  };
}

function createBmp24(width, height, pixelFn) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const imageSize = rowStride * height;
  const fileSize = 54 + imageSize;
  const buf = Buffer.alloc(fileSize);

  // BITMAPFILEHEADER (14 bytes)
  buf.write("BM", 0, 2, "ascii");
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);

  // BITMAPINFOHEADER (40 bytes)
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(imageSize, 34);
  buf.writeInt32LE(2835, 38);
  buf.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y++) {
    const bmpY = height - 1 - y; // bottom-up rows
    const rowOff = 54 + bmpY * rowStride;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y, width, height);
      const off = rowOff + x * 3;
      buf[off] = b;
      buf[off + 1] = g;
      buf[off + 2] = r;
    }
  }
  return buf;
}

function blendSprite(bg, sprite, sx, sy) {
  if (sx < 0 || sy < 0 || sx >= sprite.width || sy >= sprite.height) {
    return bg;
  }
  const idx = (sy * sprite.width + sx) * 4;
  const a = sprite.rgba[idx + 3] / 255;
  if (a <= 0) return bg;
  const inv = 1 - a;
  return [
    Math.round(sprite.rgba[idx] * a + bg[0] * inv),
    Math.round(sprite.rgba[idx + 1] * a + bg[1] * inv),
    Math.round(sprite.rgba[idx + 2] * a + bg[2] * inv),
  ];
}

const { sidebarSprite, headerSprite } = renderResizedAssets();

function sidebarPixel(x, y, w, h) {
  const nx = x / w;
  const ny = y / h;

  // Right hairline border
  if (x >= w - 2) {
    return [245, 158, 11];
  }

  // Obsidian background with subtle amber radial glow
  const glow = Math.max(0, 1 - Math.hypot((nx - 0.5) * 1.3, (ny - 0.35) * 1.2));
  let r = Math.round(18 + glow * 26);
  let g = Math.round(19 + glow * 16);
  let b = Math.round(24 + glow * 6);

  // Subtle decorative grid lines
  if (x % 24 === 0 || y % 24 === 0) {
    r += 4;
    g += 4;
    b += 6;
  }

  let rgb = [Math.min(255, r), Math.min(255, g), Math.min(255, b)];

  // Decorative accent bars under icon
  if (ny >= 0.62 && ny <= 0.635 && nx >= 0.22 && nx <= 0.78) rgb = [245, 158, 11];
  else if (ny >= 0.66 && ny <= 0.67 && nx >= 0.3 && nx <= 0.7) rgb = [94, 106, 210];

  // Center 116x116 icon around (82, 110) -> top-left (24, 52)
  rgb = blendSprite(rgb, sidebarSprite, x - 24, y - 52);
  return rgb;
}

function headerPixel(x, y, w, h) {
  if (y >= h - 2) return [245, 158, 11];
  if (x < 4) return [245, 158, 11];

  const nx = x / w;
  const ny = y / h;
  const glow = Math.max(0, 1 - Math.hypot((nx - 0.88) * 3.0, (ny - 0.5) * 1.5));
  const bg = [
    Math.min(255, Math.round(20 + glow * 18)),
    Math.min(255, Math.round(21 + glow * 11)),
    Math.min(255, Math.round(26 + glow * 4)),
  ];

  const iconX = w - headerSprite.width - 8;
  const iconY = Math.floor((h - headerSprite.height) / 2);
  return blendSprite(bg, headerSprite, x - iconX, y - iconY);
}

// NSIS bitmaps
fs.writeFileSync(path.join(installerDir, "nsis-sidebar.bmp"), createBmp24(164, 314, sidebarPixel));
fs.writeFileSync(path.join(installerDir, "nsis-header.bmp"), createBmp24(150, 57, headerPixel));

// WiX bitmaps
fs.writeFileSync(
  path.join(installerDir, "wix-dialog.bmp"),
  createBmp24(493, 312, (x, y, w, h) => {
    if (x <= 164) return sidebarPixel(x, y, 164, h);
    return [250, 250, 252];
  })
);
fs.writeFileSync(path.join(installerDir, "wix-banner.bmp"), createBmp24(493, 58, headerPixel));

console.log("Generated ShibaFont installer BMPs, public/favicon.png & docs/logo.png");
