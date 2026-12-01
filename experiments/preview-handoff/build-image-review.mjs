import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startImageReview } from './image-review-client.mjs';
import { compareRgb } from './pixel-core.mjs';

export async function buildImageReview() {
  const template = await readFile(new URL('image-review.template.html', import.meta.url), 'utf8');
  const marker = '/*__PIXEL_REVIEW_SCRIPT__*/';
  const sections = template.split(marker);
  if (sections.length !== 2) throw new Error('Expected a single script marker in the image review template.');
  const script = `(${startImageReview.toString()})(${compareRgb.toString()});`;
  if (/<\/script/i.test(script)) throw new Error('The embedded module contains a closing script tag.');
  return (sections[0] + script + sections[1]).replace(/\r\n/g, '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await writeFile(new URL('image-review.html', import.meta.url), await buildImageReview(), 'utf8');
}
