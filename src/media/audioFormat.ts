/**
 * Container sniffing for the three capture sources Phase 0 must support:
 *   - Chrome / Android MediaRecorder: audio/webm;codecs=opus
 *   - iOS Safari MediaRecorder:       audio/mp4 (AAC in fragmented MP4)
 *   - WhatsApp voice notes:           audio/ogg;codecs=opus
 *
 * We trust the bytes, not the client-supplied Content-Type: WhatsApp exports often
 * arrive as application/octet-stream or with a .opus extension.
 */

export type AudioContainer = 'webm' | 'mp4' | 'ogg' | 'wav' | 'mp3' | 'unknown';

export interface DetectedFormat {
  container: AudioContainer;
  /** Canonical MIME type we would send to Gemini first. */
  mimeType: string;
  /** File extension used for R2 keys. */
  ext: string;
}

const FORMATS: Record<AudioContainer, DetectedFormat> = {
  webm: { container: 'webm', mimeType: 'audio/webm', ext: 'webm' },
  mp4: { container: 'mp4', mimeType: 'audio/mp4', ext: 'm4a' },
  ogg: { container: 'ogg', mimeType: 'audio/ogg', ext: 'ogg' },
  wav: { container: 'wav', mimeType: 'audio/wav', ext: 'wav' },
  mp3: { container: 'mp3', mimeType: 'audio/mp3', ext: 'mp3' },
  unknown: { container: 'unknown', mimeType: 'application/octet-stream', ext: 'bin' },
};

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  if (bytes.length < offset + length) return '';
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

export function detectAudioFormat(bytes: Uint8Array): DetectedFormat {
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    // EBML magic. Matroska and WebM share it; MediaRecorder only produces WebM.
    return FORMATS.webm;
  }
  if (ascii(bytes, 0, 4) === 'OggS') return FORMATS.ogg;
  if (ascii(bytes, 4, 4) === 'ftyp') return FORMATS.mp4;
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return FORMATS.wav;
  if (ascii(bytes, 0, 3) === 'ID3' || (bytes[0] === 0xff && bytes.length > 1 && (bytes[1]! & 0xe0) === 0xe0)) {
    return FORMATS.mp3;
  }
  return FORMATS.unknown;
}

export function formatFor(container: AudioContainer): DetectedFormat {
  return FORMATS[container];
}

/**
 * MIME types to try with Gemini, in order, before falling back to a remux.
 * Gemini documents audio/ogg, wav, mp3, aac, flac and aiff. WebM and MP4 audio are the
 * whole reason this spike exists: the result of each attempt is reported back so we can
 * pin the final list once Satish runs the spike against the real API.
 */
export function geminiMimeCandidates(container: AudioContainer): string[] {
  switch (container) {
    case 'webm':
      return ['audio/webm'];
    case 'mp4':
      // Safari's audio-only MP4. video/mp4 is a documented Gemini type, so it is the
      // second attempt if audio/mp4 is refused.
      return ['audio/mp4', 'video/mp4'];
    case 'ogg':
      return ['audio/ogg'];
    case 'wav':
      return ['audio/wav'];
    case 'mp3':
      return ['audio/mp3'];
    default:
      return [];
  }
}
