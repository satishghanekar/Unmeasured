import { describe, expect, it } from 'vitest';
import { OggWriter, readOggPages } from '../../src/media/ogg';

describe('OggWriter', () => {
  it('splits a packet larger than one page across continued pages', () => {
    const w = new OggWriter(1);
    w.writeHeaderPacket(new Uint8Array(19));
    const big = new Uint8Array(255 * 255 + 1000).fill(7);
    w.addPacket({ data: big, granule: 960n });
    w.addPacket({ data: new Uint8Array(10), granule: 1920n });
    const pages = readOggPages(w.finish());
    expect(pages.every((p) => p.crcOk)).toBe(true);
    // the page holding only the first 255 lacing values of the big packet completes no packet
    expect(pages[1]!.granule).toBe(-1n);
    expect(pages[2]!.flags & 0x01).toBe(0x01); // continued
    expect(pages.at(-1)!.granule).toBe(1920n);
  });
});
