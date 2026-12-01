import type { GeminiFileInfo, GeminiPort } from '../../workers/src/lib/gemini';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const examplePrediction = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../golden/examples/example-kanda-poha.json', import.meta.url).href), 'utf8'),
).output;

export interface FakeGeminiOptions {
  /** MIME types Gemini "accepts"; others fail at `rejectAt`. */
  accepts: string[];
  rejectAt?: 'upload' | 'processing' | 'generate';
  /** Number of PROCESSING polls before ACTIVE. */
  processingPolls?: number;
  generateError?: Error & { status?: number };
  output?: unknown;
  deleteFails?: boolean;
}

export class FakeGemini implements GeminiPort {
  files = new Map<string, GeminiFileInfo & { polls: number }>();
  deleted: string[] = [];
  uploads: { mimeType: string; size: number; displayName: string }[] = [];
  private n = 0;
  constructor(private readonly o: FakeGeminiOptions) {}

  async upload(data: Blob, mimeType: string, displayName: string) {
    this.uploads.push({ mimeType, size: data.size, displayName });
    if (!this.o.accepts.includes(mimeType) && (this.o.rejectAt ?? 'generate') === 'upload') {
      throw Object.assign(new Error(`Unsupported MIME type: ${mimeType}`), { status: 400 });
    }
    const name = `files/f${++this.n}`;
    const f = { name, uri: `https://gemini/${name}`, mimeType, displayName, createTime: new Date().toISOString(), state: 'PROCESSING', polls: 0 };
    const failsProcessing = !this.o.accepts.includes(mimeType) && this.o.rejectAt === 'processing';
    if (!this.o.processingPolls && !failsProcessing) f.state = 'ACTIVE';
    this.files.set(name, f);
    return { ...f };
  }
  async get(name: string) {
    const f = this.files.get(name)!;
    f.polls++;
    if (f.polls >= (this.o.processingPolls ?? 0)) {
      f.state = !this.o.accepts.includes(f.mimeType!) && this.o.rejectAt === 'processing' ? 'FAILED' : 'ACTIVE';
    }
    return { ...f };
  }
  async delete(name: string) {
    if (this.o.deleteFails) throw new Error('delete failed');
    this.files.delete(name);
    this.deleted.push(name);
  }
  async *list() {
    for (const f of this.files.values()) yield f;
  }
  generateCalls: { mimeTypes: string[]; prompt: string }[] = [];
  async generateFromFile({ mimeType, fileUri }: { mimeType: string; fileUri: string }) {
    return this.generateFromFiles({ files: [{ mimeType, fileUri }], prompt: '' });
  }
  async generateFromFiles({ files, prompt }: { files: { mimeType: string; fileUri: string }[]; prompt: string }) {
    this.generateCalls.push({ mimeTypes: files.map((f) => f.mimeType), prompt });
    if (this.o.generateError) throw this.o.generateError;
    const bad = files.find((f) => !this.o.accepts.includes(f.mimeType));
    if (bad) throw Object.assign(new Error(`Request contains an invalid argument: unsupported mime ${bad.mimeType}`), { status: 400 });
    const text = typeof this.o.output === 'string' ? this.o.output : JSON.stringify(this.o.output ?? examplePrediction);
    return { text, usage: { promptTokens: 100, outputTokens: 50, totalTokens: 150 }, modelVersion: 'fake' };
  }
}
