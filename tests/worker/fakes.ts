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
  async generateFromFile({ mimeType }: { mimeType: string }) {
    if (this.o.generateError) throw this.o.generateError;
    if (!this.o.accepts.includes(mimeType)) throw Object.assign(new Error(`Request contains an invalid argument: unsupported mime ${mimeType}`), { status: 400 });
    return { text: JSON.stringify(this.o.output ?? examplePrediction), usage: { promptTokens: 100, outputTokens: 50, totalTokens: 150 }, modelVersion: 'fake' };
  }
}
