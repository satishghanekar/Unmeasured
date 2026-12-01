/**
 * Ogg page writer and reader (RFC 3533), enough to produce Ogg Opus (RFC 7845) from
 * remuxed WebM packets and to trim a crash-truncated Ogg file to its last whole page.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    table[i] = r >>> 0;
  }
  return table;
})();

export function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ bytes[i]!) & 0xff]!) >>> 0;
  }
  return crc >>> 0;
}

export interface OggPacket {
  data: Uint8Array;
  /** Granule position after this packet completes (-1n if not meaningful). */
  granule: bigint;
}

const FLAG_CONTINUED = 0x01;
const FLAG_BOS = 0x02;
const FLAG_EOS = 0x04;

/**
 * Writes one logical bitstream. Header packets each get their own page (required for
 * OpusHead, conventional for OpusTags); audio packets are packed up to ~`maxPageBytes`.
 */
export class OggWriter {
  private pages: Uint8Array[] = [];
  private sequence = 0;
  private segs: number[] = [];
  private body: Uint8Array[] = [];
  private bodyLen = 0;
  private granule = -1n;
  private firstPacketContinued = false;
  private wroteBos = false;

  constructor(private readonly serial: number, private readonly maxPageBytes = 4096) {}

  /** Adds a packet and immediately closes its page (used for the two header packets). */
  writeHeaderPacket(data: Uint8Array): void {
    this.addPacket({ data, granule: 0n });
    this.flush(false);
  }

  addPacket(packet: OggPacket): void {
    let offset = 0;
    let remaining = packet.data.length;
    // Lacing: N full 255 segments plus one terminating segment (< 255, may be 0).
    for (;;) {
      if (this.segs.length === 255) {
        // Packet spills into the next page; that page gets the continued flag.
        this.flush(false, true);
      }
      const seg = Math.min(255, remaining);
      this.segs.push(seg);
      this.body.push(packet.data.subarray(offset, offset + seg));
      this.bodyLen += seg;
      offset += seg;
      remaining -= seg;
      if (seg < 255) break;
    }
    this.granule = packet.granule;
    if (this.bodyLen >= this.maxPageBytes) this.flush(false);
  }

  finish(): Uint8Array {
    this.flush(true);
    const total = this.pages.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of this.pages) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  private flush(eos: boolean, packetContinues = false): void {
    if (this.segs.length === 0 && !eos) return;
    let flags = 0;
    if (!this.wroteBos) {
      flags |= FLAG_BOS;
      this.wroteBos = true;
    }
    if (this.firstPacketContinued) flags |= FLAG_CONTINUED;
    if (eos) flags |= FLAG_EOS;
    // A page on which no packet completes carries granule -1.
    const granule = packetContinues && this.segs.every((s) => s === 255) ? -1n : this.granule;

    const header = new Uint8Array(27 + this.segs.length);
    const view = new DataView(header.buffer);
    header.set([0x4f, 0x67, 0x67, 0x53]); // "OggS"
    header[4] = 0; // version
    header[5] = flags;
    view.setBigInt64(6, granule, true);
    view.setUint32(14, this.serial, true);
    view.setUint32(18, this.sequence++, true);
    view.setUint32(22, 0, true); // CRC placeholder
    header[26] = this.segs.length;
    header.set(this.segs, 27);

    const page = new Uint8Array(header.length + this.bodyLen);
    page.set(header, 0);
    let o = header.length;
    for (const b of this.body) {
      page.set(b, o);
      o += b.length;
    }
    new DataView(page.buffer).setUint32(22, oggCrc(page), true);
    this.pages.push(page);

    this.segs = [];
    this.body = [];
    this.bodyLen = 0;
    this.firstPacketContinued = packetContinues;
  }
}

export interface OggPageInfo {
  offset: number;
  length: number;
  crcOk: boolean;
  flags: number;
  granule: bigint;
}

/** Lists whole pages. Stops at the first page that is truncated or not "OggS". */
export function readOggPages(bytes: Uint8Array): OggPageInfo[] {
  const pages: OggPageInfo[] = [];
  let offset = 0;
  while (offset + 27 <= bytes.length) {
    if (bytes[offset] !== 0x4f || bytes[offset + 1] !== 0x67 || bytes[offset + 2] !== 0x67 || bytes[offset + 3] !== 0x53) break;
    const nsegs = bytes[offset + 26]!;
    if (offset + 27 + nsegs > bytes.length) break;
    let bodyLen = 0;
    for (let i = 0; i < nsegs; i++) bodyLen += bytes[offset + 27 + i]!;
    const length = 27 + nsegs + bodyLen;
    if (offset + length > bytes.length) break;
    const page = bytes.slice(offset, offset + length);
    const view = new DataView(page.buffer);
    const storedCrc = view.getUint32(22, true);
    view.setUint32(22, 0, true);
    pages.push({
      offset,
      length,
      crcOk: oggCrc(page) === storedCrc,
      flags: page[5]!,
      granule: view.getBigInt64(6, true),
    });
    offset += length;
  }
  return pages;
}
