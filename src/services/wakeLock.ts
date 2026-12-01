/**
 * Screen Wake Lock while recording or cooking (SPEC §3). Browsers drop the lock when
 * the tab is hidden, so it is re-requested when the page becomes visible again.
 * Missing support (older iOS) is not an error: recording continues either way.
 */
type Sentinel = { released: boolean; release(): Promise<void> };

export class WakeLock {
  private sentinel: Sentinel | null = null;
  private wanted = false;
  private readonly onVisible = () => {
    if (this.wanted && document.visibilityState === 'visible') void this.acquire();
  };

  get supported(): boolean {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  }

  async request(): Promise<boolean> {
    this.wanted = true;
    document.addEventListener('visibilitychange', this.onVisible);
    return this.acquire();
  }

  private async acquire(): Promise<boolean> {
    if (!this.supported || (this.sentinel && !this.sentinel.released)) return Boolean(this.sentinel);
    try {
      this.sentinel = await (navigator as Navigator & { wakeLock: { request(t: 'screen'): Promise<Sentinel> } }).wakeLock.request('screen');
      return true;
    } catch {
      return false; // e.g. low battery mode; not fatal
    }
  }

  async release(): Promise<void> {
    this.wanted = false;
    document.removeEventListener('visibilitychange', this.onVisible);
    const s = this.sentinel;
    this.sentinel = null;
    if (s && !s.released) await s.release().catch(() => {});
  }
}
