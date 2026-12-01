/** Wordmark: a vati (small bowl) with three lines of steam. */
export function LogoMark({ className = 'size-9' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden focusable="false">
      <rect width="48" height="48" rx="12" fill="var(--terracotta)" />
      <path d="M11 25h26a13 13 0 0 1-26 0Z" fill="var(--card)" />
      <path d="M8.5 25h31" stroke="var(--card)" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M18 19c-2-2.2 2-3.8 0-6.5M24 19c-2-2.2 2-3.8 0-6.5M30 19c-2-2.2 2-3.8 0-6.5" fill="none" stroke="var(--card)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoMark />
      <span className="font-display text-xl font-semibold tracking-tight">Unmeasured</span>
    </span>
  );
}
