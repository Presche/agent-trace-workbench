// The standalone reviewer embeds this function's source in its offline HTML.
export function compareRgb(before, after, width, height) {
  const totalPixels = width * height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || totalPixels > 4_000_000) return null;
  if (!(before instanceof Uint8Array) || !(after instanceof Uint8Array)) return null;
  if (before.length !== totalPixels * 3 || after.length !== before.length) return null;

  const overlayRgb = new Uint8Array(before.length);
  let changedPixels = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const r = after[i], g = after[i + 1], b = after[i + 2];
      if (before[i] === r && before[i + 1] === g && before[i + 2] === b) {
        const gray = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
        overlayRgb[i] = gray;
        overlayRgb[i + 1] = gray;
        overlayRgb[i + 2] = gray;
      } else {
        overlayRgb[i] = 214;
        overlayRgb[i + 1] = 0;
        overlayRgb[i + 2] = 102;
        changedPixels++;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  const bounds = changedPixels ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null;
  return { changedPixels, totalPixels, bounds, overlayRgb };
}
