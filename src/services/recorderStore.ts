/**
 * One recorder for the whole app, outside React. Navigating away from Capture (to look
 * something up in the Vault, say) must not stop a cook mid-sentence, so the recorder
 * lives here and the Capture screen only subscribes to it.
 */
import * as React from 'react';
import type { CapturePart } from '../db/cache';
import { AudioRecorder, type RecorderTarget } from './audioRecorder';

export interface RecorderState {
  status: 'idle' | 'starting' | 'recording' | 'saving';
  recipeId: string | null;
  sessionId: string | null;
  startedAt: number | null;
  error: 'permission' | 'unsupported' | 'storage' | 'failed' | null;
}

let recorder: AudioRecorder | null = null;
let state: RecorderState = { status: 'idle', recipeId: null, sessionId: null, startedAt: null, error: null };
const listeners = new Set<() => void>();

function set(next: Partial<RecorderState>) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn());
}

export function getRecorderState(): RecorderState {
  return state;
}

export function subscribeRecorder(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useRecorder(): RecorderState {
  return React.useSyncExternalStore(subscribeRecorder, getRecorderState, getRecorderState);
}

/** Test seam: swap in a fake recorder. */
export function setRecorderFactory(factory: () => AudioRecorder) {
  makeRecorder = factory;
}
let makeRecorder = () => new AudioRecorder();

export async function startRecording(target: RecorderTarget): Promise<void> {
  if (state.status !== 'idle') return;
  set({ status: 'starting', error: null, recipeId: target.recipeId });
  recorder = makeRecorder();
  try {
    await recorder.start(target);
    set({ status: 'recording', sessionId: recorder.sessionId, startedAt: Date.now() });
  } catch (e) {
    recorder.abandon();
    recorder = null;
    const name = e instanceof DOMException ? e.name : '';
    const error = name === 'NotAllowedError' || name === 'SecurityError' ? 'permission' : name === 'NotFoundError' || name === 'NotSupportedError' ? 'unsupported' : 'failed';
    set({ status: 'idle', recipeId: null, sessionId: null, startedAt: null, error });
  }
}

export async function stopRecording(label: string): Promise<CapturePart | null> {
  if (state.status !== 'recording' || !recorder) return null;
  set({ status: 'saving' });
  const r = recorder;
  try {
    const part = await r.stop(label);
    set({ status: 'idle', recipeId: null, sessionId: null, startedAt: null, error: r.storageError ? 'storage' : null });
    return part;
  } catch {
    // Chunks are still on disk; the recovery banner will offer them.
    set({ status: 'idle', recipeId: null, sessionId: null, startedAt: null, error: 'failed' });
    return null;
  } finally {
    recorder = null;
  }
}

export function clearRecorderError() {
  set({ error: null });
}
