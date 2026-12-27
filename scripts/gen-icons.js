const sharp = require("sharp");
const fs = require("fs");
const path = require("path");

const outDir = path.join(__dirname, "..", "public", "icons");
fs.mkdirSync(outDir, { recursive: true });

const svg = (size) => `
<svg width="${size}" height="${size}" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
  <rect width="512" height="512" rx="96" fill="#F5A623"/>
  <text x="256" y="300" font-size="300" text-anchor="middle" font-family="Segoe UI Emoji, Apple Color Emoji, Noto Color Emoji">🦁</text>
</svg>`;

async function run() {
  for (const size of [192, 512]) {
    await sharp(Buffer.from(svg(size)))
      .resize(size, size)
      .png()
      .toFile(path.join(outDir, `icon-${size}.png`));
    console.log(`wrote icon-${size}.png`);
  }
  // apple touch icon (no transparency, iOS ignores alpha anyway but flatten to be safe)
  await sharp(Buffer.from(svg(180)))
    .resize(180, 180)
    .flatten({ background: "#F5A623" })
    .png()
    .toFile(path.join(outDir, "apple-touch-icon.png"));
  console.log("wrote apple-touch-icon.png");
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
