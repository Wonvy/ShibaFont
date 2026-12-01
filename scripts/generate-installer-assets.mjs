import fs from "node:fs";
import path from "node:path";

const installerDir = path.join("d:", "Code", "ShibaFont", "src-tauri", "installer");
const docsDir = path.join("d:", "Code", "ShibaFont", "docs");
fs.mkdirSync(installerDir, { recursive: true });
fs.mkdirSync(docsDir, { recursive: true });

// Copy app-icon.svg to docs/logo.svg
fs.copyFileSync(
  path.join("d:", "Code", "ShibaFont", "app-icon.svg"),
  path.join(docsDir, "logo.svg")
);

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

function drawShibaEmblem(nx, ny, cx, cy, scale) {
  const lx = (nx - cx) / scale;
  const ly = (ny - cy) / scale;

  const inEarL =
    lx >= -0.32 && lx <= -0.06 && ly >= -0.44 && ly <= -0.14 && ly + 0.44 >= Math.abs(lx + 0.19) * 1.15;
  const inEarR =
    lx >= 0.06 && lx <= 0.32 && ly >= -0.44 && ly <= -0.14 && ly + 0.44 >= Math.abs(lx - 0.19) * 1.15;
  const inHead = Math.hypot(lx / 0.36, (ly - 0.06) / 0.34) <= 1.0;

  if (!inEarL && !inEarR && !inHead) return null;

  // 'A' glyph cutout inside face
  const ax = Math.abs(lx);
  const inLeftLeg = ly >= -0.14 && ly <= 0.24 && Math.abs(lx + (ly + 0.14) * 0.42) < 0.046;
  const inRightLeg = ly >= -0.14 && ly <= 0.24 && Math.abs(lx - (ly + 0.14) * 0.42) < 0.046;
  const inBar = ly >= 0.08 && ly <= 0.14 && ax <= 0.11;

  if (inLeftLeg || inRightLeg || inBar) {
    return [20, 21, 26]; // dark obsidian cutout
  }
  return [245, 158, 11]; // warm shiba amber #F59E0B
}

function sidebarPixel(x, y, w, h) {
  const nx = x / w;
  const ny = y / h;
  // Obsidian background with subtle amber radial glow
  const glow = Math.max(0, 1 - Math.hypot((nx - 0.5) * 1.3, (ny - 0.36) * 1.2));
  let r = Math.round(18 + glow * 26);
  let g = Math.round(19 + glow * 16);
  let b = Math.round(24 + glow * 6);

  // Subtle decorative grid lines
  if (x % 24 === 0 || y % 24 === 0) {
    r += 4;
    g += 4;
    b += 6;
  }
  // Right hairline border
  if (x >= w - 2) {
    return [245, 158, 11];
  }

  const emblem = drawShibaEmblem(nx, ny * (h / w), 0.5, 0.36 * (h / w), 0.72);
  if (emblem) return emblem;

  // Decorative accent bars under emblem
  if (ny >= 0.62 && ny <= 0.635 && nx >= 0.22 && nx <= 0.78) return [245, 158, 11];
  if (ny >= 0.66 && ny <= 0.67 && nx >= 0.3 && nx <= 0.7) return [94, 106, 210];

  return [Math.min(255, r), Math.min(255, g), Math.min(255, b)];
}

function headerPixel(x, y, w, h) {
  const nx = x / w;
  const ny = y / h;
  const bg = [20, 21, 26];
  if (y >= h - 2) return [245, 158, 11];

  const emblem = drawShibaEmblem(nx * (w / h), ny, (w / h) - 0.55, 0.5, 0.85);
  if (emblem) return emblem;

  // Subtle top-left accent stripe
  if (x < 4) return [245, 158, 11];
  return bg;
}

// NSIS bitmaps
fs.writeFileSync(path.join(installerDir, "nsis-sidebar.bmp"), createBmp24(164, 314, sidebarPixel));
fs.writeFileSync(path.join(installerDir, "nsis-header.bmp"), createBmp24(150, 57, headerPixel));

// WiX bitmaps
fs.writeFileSync(path.join(installerDir, "wix-dialog.bmp"), createBmp24(493, 312, (x, y, w, h) => {
  if (x <= 164) return sidebarPixel(x, y, 164, h);
  return [250, 250, 252];
}));
fs.writeFileSync(path.join(installerDir, "wix-banner.bmp"), createBmp24(493, 58, headerPixel));

console.log("Generated ShibaFont installer BMPs & docs/logo.svg");
