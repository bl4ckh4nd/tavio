import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A linked icon missing from public/ is answered with the app's HTML, which no browser shows as an icon.
const links = [...readFileSync('index.html', 'utf8').matchAll(/<link rel="(icon|apple-touch-icon)" href="\/([^"]+)"([^>]*)>/g)]
  .map(([, rel, file, rest]) => ({ rel, file, sizes: /sizes="([^"]+)"/.exec(rest)?.[1] }));

const MAGIC: Record<string, number[]> = { ico: [0, 0, 1, 0], png: [0x89, 0x50, 0x4e, 0x47] };

describe('site icons', () => {
  it('are linked from the page, as an ICO, an SVG and a touch icon', () => {
    expect(links.map(link => link.file.split('.').pop()).sort()).toEqual(['ico', 'png', 'svg']);
  });

  it.each(links)('$file is in public/ as the file type it is named for', ({ file }) => {
    const path = `public/${file}`;
    expect(existsSync(path)).toBe(true);
    const bytes = readFileSync(path);
    const type = file.split('.').pop()!;
    if (type === 'svg') expect(bytes.toString('utf8')).toMatch(/^<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    else expect([...bytes.subarray(0, 4)]).toEqual(MAGIC[type]);
  });

  it('holds every size the ICO link names', () => {
    const ico = links.find(link => link.file.endsWith('.ico'))!;
    const bytes = readFileSync(`public/${ico.file}`);
    // Each directory entry is 16 bytes after a 6-byte header; width and height 0 mean 256.
    const held = Array.from({ length: bytes.readUInt16LE(4) }, (_, i) => `${bytes[6 + i * 16] || 256}x${bytes[7 + i * 16] || 256}`);
    expect(held.sort()).toEqual(ico.sizes!.split(' ').sort());
  });
});
