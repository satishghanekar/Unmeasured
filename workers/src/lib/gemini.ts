/**
 * Thin port over the Gemini Files + generateContent APIs. The spike pipeline, the
 * sweeper and the golden-set runner depend on this interface rather than on
 * @google/genai directly, so tests can swap in a fake and so the model id is always
 * injected from config (never hardcoded; SPEC §9 rules).
 */
import { GoogleGenAI } from '@google/genai';

export interface GeminiFileInfo {
  name: string;
  uri?: string;
  mimeType?: string;
  displayName?: string;
  /** RFC 3339 timestamp. */
  createTime?: string;
  state?: string;
  error?: string;
}

export interface GenerateResult {
  text: string;
  usage: {
    promptTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
  modelVersion?: string;
}

export interface GeminiPort {
  upload(data: Blob, mimeType: string, displayName: string): Promise<GeminiFileInfo>;
  get(name: string): Promise<GeminiFileInfo>;
  delete(name: string): Promise<void>;
  list(): AsyncIterable<GeminiFileInfo>;
  generateFromFile(args: {
    model: string;
    fileUri: string;
    mimeType: string;
    prompt: string;
    responseJsonSchema: unknown;
  }): Promise<GenerateResult>;
  /** One request over several uploaded files (audio segments + scan pages), in order. */
  generateFromFiles(args: {
    model: string;
    files: { fileUri: string; mimeType: string }[];
    prompt: string;
    responseJsonSchema: unknown;
  }): Promise<GenerateResult>;
}

/** Errors from Gemini carry an HTTP status when the SDK has one. */
export function errorStatus(err: unknown): number | undefined {
  const s = (err as { status?: unknown })?.status;
  return typeof s === 'number' ? s : undefined;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toInfo(f: {
  name?: string;
  uri?: string;
  mimeType?: string;
  displayName?: string;
  createTime?: string;
  state?: string;
  error?: { message?: string };
}): GeminiFileInfo {
  return {
    name: f.name ?? '',
    uri: f.uri,
    mimeType: f.mimeType,
    displayName: f.displayName,
    createTime: f.createTime,
    state: f.state,
    error: f.error?.message,
  };
}

export function createGeminiPort(apiKey: string): GeminiPort {
  const ai = new GoogleGenAI({ apiKey });
  return {
    async upload(data, mimeType, displayName) {
      const f = await ai.files.upload({ file: data, config: { mimeType, displayName } });
      return toInfo(f);
    },
    async get(name) {
      return toInfo(await ai.files.get({ name }));
    },
    async delete(name) {
      await ai.files.delete({ name });
    },
    async *list() {
      const pager = await ai.files.list({ config: { pageSize: 100 } });
      for await (const f of pager) yield toInfo(f);
    },
    async generateFromFile({ model, fileUri, mimeType, prompt, responseJsonSchema }) {
      return this.generateFromFiles({ model, files: [{ fileUri, mimeType }], prompt, responseJsonSchema });
    },
    async generateFromFiles({ model, files, prompt, responseJsonSchema }) {
      const res = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts: [...files.map((f) => ({ fileData: f })), { text: prompt }] }],
        config: {
          responseMimeType: 'application/json',
          responseJsonSchema,
          temperature: 0.2,
        },
      });
      return {
        text: res.text ?? '',
        usage: {
          promptTokens: res.usageMetadata?.promptTokenCount,
          outputTokens: res.usageMetadata?.candidatesTokenCount,
          totalTokens: res.usageMetadata?.totalTokenCount,
        },
        modelVersion: res.modelVersion,
      };
    },
  };
}
