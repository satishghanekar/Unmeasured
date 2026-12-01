export {};
// Shared test setup. DOM-only pieces are guarded so node-environment tests are unaffected.
if (typeof window !== 'undefined') {
  await import('fake-indexeddb/auto');
  const { cleanup } = await import('@testing-library/react');
  const { afterEach, expect } = await import('vitest');
  const matchers = await import('vitest-axe/matchers');
  expect.extend(matchers);
  afterEach(() => cleanup());
  // jsdom lacks matchMedia.
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
