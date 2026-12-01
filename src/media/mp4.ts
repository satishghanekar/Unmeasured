/** Top-level ISO BMFF box walker, used to validate and trim Safari's fragmented MP4. */

export interface Mp4Box {
  type: string;
  offset: number;
  size: number;
  /** True if the declared size runs past the end of the buffer. */
  truncated: boolean;
}

export function readTopLevelBoxes(bytes: Uint8Array): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    let size = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (!/^[\x20-\x7e]{4}$/.test(type)) break; // not a box header: garbage after a crash
    if (size === 1) {
      if (offset + 16 > bytes.length) {
        boxes.push({ type, offset, size: bytes.length - offset, truncated: true });
        break;
      }
      size = Number(view.getBigUint64(offset + 8));
    } else if (size === 0) {
      size = bytes.length - offset; // box extends to end of file
    }
    if (size < 8) break;
    const truncated = offset + size > bytes.length;
    boxes.push({ type, offset, size, truncated });
    if (truncated) break;
    offset += size;
  }
  return boxes;
}

/**
 * Trims a fragmented MP4 to the last complete moof+mdat pair. Returns the byte length to
 * keep, or 0 if the file has no usable init segment (ftyp + moov).
 */
export function lastPlayableMp4Offset(bytes: Uint8Array): { keep: number; fragments: number; reason?: string } {
  const boxes = readTopLevelBoxes(bytes);
  const moovIdx = boxes.findIndex((b) => b.type === 'moov' && !b.truncated);
  if (boxes[0]?.type !== 'ftyp' || moovIdx < 0) return { keep: 0, fragments: 0, reason: 'missing ftyp/moov init segment' };
  let keep = boxes[moovIdx]!.offset + boxes[moovIdx]!.size;
  let fragments = 0;
  let pendingMoof: Mp4Box | null = null;
  for (const box of boxes.slice(moovIdx + 1)) {
    if (box.truncated) break;
    if (box.type === 'moof') {
      pendingMoof = box;
    } else if (box.type === 'mdat') {
      if (pendingMoof) {
        fragments++;
        pendingMoof = null;
      }
      keep = box.offset + box.size;
    } else if (!pendingMoof) {
      keep = box.offset + box.size; // e.g. a trailing mfra/free box
    }
  }
  // Non-fragmented MP4 (mdat before moov) is complete by definition if moov is intact.
  const mdatBeforeMoov = boxes.slice(0, moovIdx).some((b) => b.type === 'mdat' && !b.truncated);
  if (mdatBeforeMoov) keep = Math.max(keep, boxes[moovIdx]!.offset + boxes[moovIdx]!.size);
  return { keep, fragments };
}
