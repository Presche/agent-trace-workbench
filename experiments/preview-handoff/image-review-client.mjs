// Embedded by build-image-review.mjs. Keep all browser dependencies inside this function.
export function startImageReview(compareRgb) {
  const element = id => document.getElementById(id);
  const names = { before: 'Before', after: 'After' };
  const state = { before: null, after: null };
  const status = element('status');
  const visual = element('visual');
  const diff = element('diff');
  const download = element('download');
  const metrics = element('metrics');
  const bounds = element('bounds');
  const count = new Intl.NumberFormat('en-US');
  const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 8 });
  let revision = 0;

  function resetResult() {
    revision++;
    visual.hidden = true;
    diff.hidden = true;
    download.hidden = true;
    download.disabled = true;
    metrics.textContent = '';
    bounds.textContent = '';
    diff.width = diff.height = 0;
  }

  function refresh() {
    const { before, after } = state;
    const issues = Object.keys(state).filter(side => state[side]?.error);
    if (issues.length) {
      status.textContent = issues.map(side => names[side] + ' image: ' + state[side].error).join(' ');
      return;
    }
    const loading = Object.keys(state).find(side => state[side] && !state[side].rgb);
    if (loading) {
      status.textContent = 'Reading the ' + loading + ' image…';
      return;
    }
    if (!before || !after) {
      const selected = before ?? after;
      status.textContent = selected ? selected.name + ' is ready. Choose the ' + (before ? 'after' : 'before') + ' image.' : '';
      return;
    }
    if (before.width !== after.width || before.height !== after.height) {
      status.textContent = 'Image dimensions differ. Before is ' + before.width + ' × ' + before.height +
        ' px and after is ' + after.width + ' × ' + after.height + ' px. Choose images of the same size.';
      return;
    }
    const result = compareRgb(before.rgb, after.rgb, before.width, before.height);
    if (!result) throw new Error('Could not compare the selected images.');
    const { changedPixels, totalPixels, overlayRgb } = result;
    metrics.textContent = count.format(changedPixels) + ' of ' + count.format(totalPixels) +
      ' pixels changed (' + percent.format(changedPixels / totalPixels) + ').';
    visual.hidden = false;
    if (!changedPixels) {
      status.textContent = 'The screenshots are identical.';
      return;
    }
    const box = result.bounds;
    bounds.textContent = 'Changed region: x ' + box.x + ', y ' + box.y + ' · ' + box.width + ' × ' + box.height + ' px';
    diff.width = before.width;
    diff.height = before.height;
    const context = diff.getContext('2d', { alpha: false });
    const overlay = context.createImageData(before.width, before.height);
    for (let src = 0, dst = 0; src < overlayRgb.length; src += 3, dst += 4) {
      overlay.data[dst] = overlayRgb[src];
      overlay.data[dst + 1] = overlayRgb[src + 1];
      overlay.data[dst + 2] = overlayRgb[src + 2];
      overlay.data[dst + 3] = 255;
    }
    context.putImageData(overlay, 0, 0);
    diff.hidden = false;
    download.hidden = false;
    download.disabled = false;
    status.textContent = 'Compared ' + before.name + ' and ' + after.name + '.';
  }

  async function dimensions(file) {
    if (file.size > 24 * 1024 * 1024) throw new Error('Choose a PNG no larger than 24 MiB.');
    const bytes = await file.slice(0, 33).arrayBuffer();
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    const header = new DataView(bytes);
    if (bytes.byteLength !== 33 || !signature.every((value, index) => header.getUint8(index) === value) ||
        header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) {
      throw new Error('Choose a valid PNG screenshot.');
    }
    const width = header.getUint32(16), height = header.getUint32(20);
    if (!width || !height || width * height > 4_000_000) throw new Error('Choose a PNG with nonzero dimensions and at most 4 million pixels.');
    return { width, height };
  }

  async function load(side, files) {
    const image = element(side + '-image');
    const previous = state[side];
    const record = {};
    state[side] = record;
    resetResult();
    image.hidden = true;
    image.removeAttribute('src');
    if (previous?.url) URL.revokeObjectURL(previous.url);
    refresh();
    try {
      if (files.length !== 1) throw new Error('Choose one PNG screenshot.');
      const file = files[0];
      const { width, height } = await dimensions(file);
      if (state[side] !== record) return;
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      let pixels;
      try {
        if (state[side] !== record) return;
        if (bitmap.width !== width || bitmap.height !== height) throw new Error('PNG dimensions could not be verified.');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
        context.drawImage(bitmap, 0, 0);
        pixels = context.getImageData(0, 0, width, height).data;
      } finally {
        bitmap.close();
      }
      // Display the exact composited frame used by the comparison, including for animated PNGs.
      const preview = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (state[side] !== record) return;
      if (!preview) throw new Error('Could not prepare the PNG preview.');
      const rgb = new Uint8Array(width * height * 3);
      for (let src = 0, dst = 0; src < pixels.length; src += 4, dst += 3) {
        rgb[dst] = pixels[src];
        rgb[dst + 1] = pixels[src + 1];
        rgb[dst + 2] = pixels[src + 2];
      }
      Object.assign(record, { width, height, rgb, name: file.name, url: URL.createObjectURL(preview) });
      image.src = record.url;
      image.alt = names[side] + ' screenshot, ' + file.name;
      image.hidden = false;
      refresh();
    } catch (error) {
      if (state[side] !== record) return;
      record.error = error.name === 'Error' ? error.message : 'Could not decode this PNG screenshot.';
      resetResult();
      refresh();
    }
  }

  for (const side of Object.keys(state)) {
    const input = element(side + '-file');
    const drop = element(side + '-drop');
    input.addEventListener('change', () => {
      const files = Array.from(input.files);
      input.value = '';
      if (files.length) void load(side, files);
    });
    drop.addEventListener('dragover', event => {
      event.preventDefault();
      drop.classList.add('is-dragged');
    });
    drop.addEventListener('dragleave', event => {
      if (!drop.contains(event.relatedTarget)) drop.classList.remove('is-dragged');
    });
    drop.addEventListener('drop', event => {
      event.preventDefault();
      drop.classList.remove('is-dragged');
      void load(side, Array.from(event.dataTransfer.files));
    });
  }

  download.addEventListener('click', async () => {
    if (download.disabled) return;
    const version = revision;
    download.disabled = true;
    try {
      const blob = await new Promise(resolve => diff.toBlob(resolve, 'image/png'));
      if (version !== revision) return;
      if (!blob) throw new Error();
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = 'screenshot-difference.png';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (version === revision) status.textContent = 'Could not export the difference PNG. Try downloading again.';
    } finally {
      if (version === revision) download.disabled = false;
    }
  });
  resetResult();
}
