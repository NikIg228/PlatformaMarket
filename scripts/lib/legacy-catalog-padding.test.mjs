import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { whitenLegacyCatalogPadding } from "./legacy-catalog-padding.mjs";

const size = 1200;
const gray = "#F7F8FA";
const productColor = "#C04A18";

function image(width, height, background) {
  return sharp({ create: { width, height, channels: 3, background } });
}

test("whitens paired legacy bands on wide and tall images", async () => {
  for (const [width, height] of [[1200, 800], [800, 1200]]) {
    const legacy = await image(width, height, productColor)
      .extend({ top: (size - height) / 2, bottom: (size - height) / 2, left: (size - width) / 2, right: (size - width) / 2, background: gray })
      .webp({ quality: 86 })
      .toBuffer();
    const thumb = await whitenLegacyCatalogPadding(legacy);
    assert.ok(thumb);
    const { data, info } = await sharp(thumb).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [600, 600]);
    assert.deepEqual([...data.subarray(0, 3)], [255, 255, 255]);
    const center = (300 * info.width + 300) * info.channels;
    assert.ok(data[center] > 175 && data[center + 1] < 90 && data[center + 2] < 40);
  }
});

test("keeps white backgrounds and one-sided gray edges in the original photo", async () => {
  const white = await image(size, size, "#FFFFFF").webp().toBuffer();
  const oneSided = await image(size, 1000, productColor)
    .extend({ top: 200, bottom: 0, left: 0, right: 0, background: gray })
    .webp()
    .toBuffer();
  assert.equal(await whitenLegacyCatalogPadding(white), null);
  assert.equal(await whitenLegacyCatalogPadding(oneSided), null);
});
