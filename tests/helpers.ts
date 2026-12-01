import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Avoid the global URL: under jsdom it is jsdom's, which node's fileURLToPath rejects.
export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

export function chromeChunks(): Uint8Array[] {
  const dir = join(FIXTURES, 'chrome-webm');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.webm'))
    .sort()
    .map((f) => new Uint8Array(readFileSync(join(dir, f))));
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Splits bytes into fixed-size slices, like MediaRecorder blobs that ignore box boundaries. */
export function slice(bytes: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) out.push(bytes.slice(i, i + size));
  return out;
}

export const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

/** Decodes with ffmpeg; returns { ok, stderr, durationSec }. */
export function ffmpegDecode(bytes: Uint8Array, ext: string): { ok: boolean; stderr: string; durationSec: number } {
  const dir = mkdtempSync(join(tmpdir(), 'um-'));
  const file = join(dir, `in.${ext}`);
  writeFileSync(file, bytes);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim();
  return { ok: r.status === 0 && r.stderr.trim() === '', stderr: r.stderr, durationSec: Number(probe) };
}
