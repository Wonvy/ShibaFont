import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const masterIconPath = path.join(rootDir, "app-icon.png");
const installerDir = path.join(rootDir, "src-tauri", "installer");
const bannerMasterPath = path.join(installerDir, "banner-master.png");
const docsDir = path.join(rootDir, "docs");
const publicDir = path.join(rootDir, "public");

fs.mkdirSync(installerDir, { recursive: true });
fs.mkdirSync(docsDir, { recursive: true });
fs.mkdirSync(publicDir, { recursive: true });

if (!fs.existsSync(masterIconPath)) {
  throw new Error(`Missing master icon: ${masterIconPath}`);
}
if (!fs.existsSync(bannerMasterPath)) {
  throw new Error(`Missing unified 1292x360 banner master: ${bannerMasterPath}`);
}

/**
 * Generates unified Shiba Suite installer bitmaps from src-tauri/installer/banner-master.png
 * (646x180 .. 1292x360 multi-DPI NSIS hero BMPs + legacy NSIS/WiX BMPs) as well as
 * public/favicon.png and docs/logo.png from app-icon.png.
 */
const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function Save-Bmp24([System.Drawing.Bitmap]$src, [string]$outPath) {
  $bmp24 = New-Object System.Drawing.Bitmap($src.Width, $src.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp24)
  $g.Clear([System.Drawing.Color]::White)
  $g.DrawImage($src, 0, 0, $src.Width, $src.Height)
  $g.Dispose()
  $bmp24.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $bmp24.Dispose()
}

function Resize-Bitmap([System.Drawing.Bitmap]$img, [int]$w, [int]$h) {
  $dst = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($dst)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $ia = New-Object System.Drawing.Imaging.ImageAttributes
  $ia.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $g.DrawImage($img, (New-Object System.Drawing.Rectangle(0, 0, $w, $h)), 0, 0, $img.Width, $img.Height, [System.Drawing.GraphicsUnit]::Pixel, $ia)
  $ia.Dispose()
  $g.Dispose()
  return $dst
}

$icon = [System.Drawing.Bitmap]::FromFile('${masterIconPath.replace(/'/g, "''")}')
$fav = Resize-Bitmap $icon 128 128
$fav.Save('${path.join(publicDir, "favicon.png").replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$fav.Dispose()
$logo = Resize-Bitmap $icon 256 256
$logo.Save('${path.join(docsDir, "logo.png").replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$logo.Dispose()
$icon.Dispose()

$banner = [System.Drawing.Bitmap]::FromFile('${bannerMasterPath.replace(/'/g, "''")}')
$dpiSizes = @(
  @{ suf = '100'; w = 646;  h = 180 },
  @{ suf = '125'; w = 808;  h = 225 },
  @{ suf = '150'; w = 969;  h = 270 },
  @{ suf = '175'; w = 1131; h = 315 },
  @{ suf = '200'; w = 1292; h = 360 }
)
foreach ($s in $dpiSizes) {
  $r = Resize-Bitmap $banner $s.w $s.h
  Save-Bmp24 $r (Join-Path '${installerDir.replace(/'/g, "''")}' ("nsis-hero-" + $s.suf + ".bmp"))
  $r.Dispose()
}

function Crop-Mascot([System.Drawing.Bitmap]$b, [int]$size) {
  $left = [Math]::Max(0, [int]($b.Width - $b.Height * 1.12))
  $rect = New-Object System.Drawing.Rectangle($left, 0, [Math]::Min($b.Height, $b.Width - $left), $b.Height)
  $crop = $b.Clone($rect, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $res = Resize-Bitmap $crop $size $size
  $crop.Dispose()
  return $res
}

function Make-Header([System.Drawing.Bitmap]$b, [int]$w, [int]$h) {
  $bg = $b.GetPixel(4, [int]($b.Height / 2))
  $canvas = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($canvas)
  $g.Clear($bg)
  $sw = [int][Math]::Round($b.Width * ($h / [double]$b.Height))
  $scaled = Resize-Bitmap $b $sw $h
  if ($sw -le $w) {
    $g.DrawImage($scaled, $w - $sw, 0, $sw, $h)
  } else {
    $x0 = $sw - $w
    $g.DrawImage($scaled, (New-Object System.Drawing.Rectangle(0, 0, $w, $h)), $x0, 0, $w, $h, [System.Drawing.GraphicsUnit]::Pixel)
  }
  $scaled.Dispose()
  $g.Dispose()
  return $canvas
}

function Make-Sidebar([System.Drawing.Bitmap]$b, [int]$w, [int]$h) {
  $cTop = $b.GetPixel(10, 10)
  $cBot = $b.GetPixel($b.Width - 10, $b.Height - 10)
  $canvas = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($canvas)
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Point(0, 0)),
    (New-Object System.Drawing.Point(0, $h)),
    $cTop, $cBot
  )
  $g.FillRectangle($brush, 0, 0, $w, $h)
  $brush.Dispose()
  $mascot = Crop-Mascot $b $w
  $g.DrawImage($mascot, 0, [int](($h - $w) * 0.35), $w, $w)
  $mascot.Dispose()
  $g.Dispose()
  return $canvas
}

$hdr = Make-Header $banner 150 57
Save-Bmp24 $hdr '${path.join(installerDir, "nsis-header.bmp").replace(/'/g, "''")}'
$hdr.Dispose()

$side = Make-Sidebar $banner 164 314
Save-Bmp24 $side '${path.join(installerDir, "nsis-sidebar.bmp").replace(/'/g, "''")}'
$side.Dispose()

$wixB = Make-Header $banner 493 58
Save-Bmp24 $wixB '${path.join(installerDir, "wix-banner.bmp").replace(/'/g, "''")}'
$wixB.Dispose()

$wixSide = Make-Sidebar $banner 164 312
$wixD = New-Object System.Drawing.Bitmap(493, 312, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($wixD)
$g.Clear([System.Drawing.Color]::White)
$g.DrawImage($wixSide, 0, 0, 164, 312)
$g.Dispose()
$wixSide.Dispose()
Save-Bmp24 $wixD '${path.join(installerDir, "wix-dialog.bmp").replace(/'/g, "''")}'
$wixD.Dispose()

$banner.Dispose()
`;

execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", psScript], {
  stdio: "inherit",
});

console.log("Generated unified ShibaFont installer hero & fallback BMPs from banner-master.png");
