import sharp from "sharp";

const size = 1200;

function isLegacyPadding(pixels, offset) {
  return Math.abs(pixels[offset] - 246) <= 4
    && Math.abs(pixels[offset + 1] - 248) <= 4
    && Math.abs(pixels[offset + 2] - 250) <= 4;
}

function paddingDepth(pixels, horizontal, fromEnd) {
  const stride = horizontal ? size : 1;
  const step = horizontal ? 1 : size;
  const firstLine = fromEnd ? size - 1 : 0;
  const direction = fromEnd ? -1 : 1;
  for (let depth = 0; depth < size / 2; depth += 1) {
    const start = (firstLine + direction * depth) * stride;
    let matches = 0;
    for (let i = 0; i < size; i += 1) {
      if (isLegacyPadding(pixels, (start + i * step) * 3)) matches += 1;
    }
    // Legacy WebP compression can shift a few pixels at the boundary.
    if (matches < size * 0.995) return depth;
  }
  return 0;
}

export async function whitenLegacyCatalogPadding(source) {
  const image = sharp(source);
  const metadata = await image.metadata();
  if (metadata.width !== size || metadata.height !== size || metadata.hasAlpha) return null;
  const pixels = await image.toColourspace("srgb").raw().toBuffer();

  for (const horizontal of [true, false]) {
    const start = paddingDepth(pixels, horizontal, false);
    const end = paddingDepth(pixels, horizontal, true);
    // The old contain operation padded opposite edges equally. Leave unrelated
    // backgrounds and ambiguous one-sided bands alone.
    if (!start || !end || Math.abs(start - end) > 4) continue;

    for (let y = 0; y < size; y += 1) {
      if (horizontal) {
        if (y < start || y >= size - end) pixels.fill(255, y * size * 3, (y + 1) * size * 3);
      } else {
        pixels.fill(255, y * size * 3, (y * size + start) * 3);
        pixels.fill(255, ((y + 1) * size - end) * 3, (y + 1) * size * 3);
      }
    }
    return sharp(pixels, { raw: { width: size, height: size, channels: 3 } })
      .resize(600, 600)
      .webp({ quality: 86 })
      .toBuffer();
  }
  return null;
}
