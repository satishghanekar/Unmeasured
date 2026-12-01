/**
 * Kitchen Cook Mode (SPEC §3, Phase 4). Full screen, no nav rail. iPad: 62/38 split with
 * the step on the left and ingredients on the right; phones stack. Screen stays on
 * (Wake Lock). Works from the copy saved on the device, so it runs in Airplane Mode.
 *
 *  - Timers appear only for durations a person has verified (never an AI guess).
 *  - Each step can play the cook's own voice for that step, trimmed ±2 s per step,
 *    at a personal speed kept in localStorage `unmeasured:audio_speed`.
 *  - Ingredients named in the current step are shown inline ("peek").
 */
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, Timer as TimerIcon, Volume2, X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { useRecipe } from '../hooks/useRecipe';
import { cn } from '../lib/utils';
import type { DraftIngredient, DraftStep } from '../schemas/draft';
import { WakeLock } from '../services/wakeLock';

export const AUDIO_SPEED_KEY = 'unmeasured:audio_speed';
const TRIM_KEY = (stepId: string) => `unmeasured:audio_trim:${stepId}`;
const SPEEDS = [0.75, 1, 1.25, 1.5] as const;

function readJson<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private mode: fine, it just won't be remembered */
  }
}

/** Ingredients whose name appears in the step text. */
export function ingredientsInStep(step: DraftStep, ingredients: DraftIngredient[]): DraftIngredient[] {
  const text = step.instruction_display.toLocaleLowerCase();
  return ingredients.filter((i) => {
    const name = i.name_display.trim().toLocaleLowerCase();
    if (name.length < 2) return false;
    if (text.includes(name)) return true;
    // Marathi/Hindi inflect nouns ("खोबरं" -> "खोबऱ्याचं"); match on the first word's stem.
    const stem = name.split(/\s+/)[0]!.slice(0, Math.max(2, name.split(/\s+/)[0]!.length - 1));
    return stem.length >= 2 && text.includes(stem);
  });
}

export function CookPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { detail, fromCache, audio } = useRecipe(id);
  const [i, setI] = React.useState(0);
  const headingRef = React.useRef<HTMLHeadingElement>(null);

  React.useEffect(() => {
    const lock = new WakeLock();
    void lock.request();
    return () => void lock.release();
  }, []);

  const snap = detail?.published?.snapshot;
  const steps = snap?.steps ?? [];
  const go = React.useCallback(
    (n: number) => {
      setI((cur) => {
        const next = Math.min(Math.max(0, n), Math.max(0, steps.length - 1));
        if (next !== cur) requestAnimationFrame(() => headingRef.current?.focus());
        return next;
      });
    },
    [steps.length],
  );

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === 'ArrowRight') go(i + 1);
      if (e.key === 'ArrowLeft') go(i - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, i]);

  React.useEffect(() => {
    document.title = `${snap?.title ?? t('cook.title')} · Unmeasured`;
  }, [snap?.title, t]);

  if (detail === undefined) {
    return (
      <p role="status" className="p-8 text-muted-foreground">
        {t('recipe.loading')}
      </p>
    );
  }
  if (!detail || !snap) {
    return (
      <div className="p-8">
        <h1 className="text-3xl font-semibold">{t('cook.title')}</h1>
        <p className="mt-4">{detail ? t('recipe.notPublished') : t('cook.notAvailable')}</p>
        <Link to="/vault" className="mt-4 inline-block font-semibold">
          {t('recipe.back')}
        </Link>
      </div>
    );
  }

  const step = steps[i]!;
  const lang = snap.original_languages[0];
  const peek = ingredientsInStep(step, snap.ingredients);

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center gap-3 border-b border-border bg-card px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <Button variant="ghost" size="icon" onClick={() => navigate(`/recipes/${id}`)} aria-label={t('cook.exit')}>
          <X aria-hidden />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold" lang={lang}>
            {snap.title}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t('cook.stepOf', { n: i + 1, total: steps.length })}
            {fromCache && ` · ${t('cook.fromDevice')}`}
          </p>
        </div>
      </header>

      <div className="grid flex-1 gap-6 p-4 md:grid-cols-[62fr_38fr] md:p-8">
        <main className="flex min-w-0 flex-col gap-6" aria-labelledby="cook-step-h">
          <Card className="flex flex-col gap-5 p-6 md:p-8">
            <h2 id="cook-step-h" ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-muted-foreground focus:outline-none">
              {t('review.stepLabel', { n: step.step_number })}
            </h2>
            <p className="text-2xl leading-relaxed md:text-3xl" lang={lang}>
              {step.instruction_display}
            </p>
            {peek.length > 0 && (
              <ul className="flex flex-wrap gap-2" aria-label={t('cook.peek')}>
                {peek.map((ing) => (
                  <li key={ing.id} className="rounded-full bg-accent px-4 py-2 text-accent-foreground" lang={lang}>
                    <span className="font-semibold">{ing.name_display}</span>
                    {ing.quantity_original ? ` · ${ing.quantity_original}` : ''}
                  </li>
                ))}
              </ul>
            )}
            {step.sensory_cues.map((c) => (
              <p key={c.id} className="rounded-lg bg-sunken px-4 py-3 text-lg">
                <span className="font-semibold">{t(`recipe.cue.${c.type}`)}: </span>
                <span lang={lang}>{c.text}</span>
              </p>
            ))}
            {step.duration_sec && step.provenance.duration?.resolution === 'verified' ? <StepTimer key={`timer-${step.id}`} seconds={step.duration_sec} stepNumber={step.step_number} /> : null}
            {step.audio_media_id && <StepAudio key={`audio-${step.id}`} step={step} load={audio} />}
          </Card>

          <nav className="grid grid-cols-2 gap-3" aria-label={t('cook.stepsNav')}>
            <Button size="kitchen" variant="outline" disabled={i === 0} onClick={() => go(i - 1)}>
              <ChevronLeft aria-hidden />
              {t('cook.previous')}
            </Button>
            {i < steps.length - 1 ? (
              <Button size="kitchen" onClick={() => go(i + 1)}>
                {t('cook.next')}
                <ChevronRight aria-hidden />
              </Button>
            ) : (
              <Button size="kitchen" onClick={() => navigate(`/recipes/${id}`)}>
                {t('cook.done')}
              </Button>
            )}
          </nav>
        </main>

        <aside aria-labelledby="cook-ing-h" className="min-w-0">
          <h2 id="cook-ing-h" className="text-xl font-semibold">
            {t('recipe.ingredients')}
          </h2>
          <ul className="mt-3 flex flex-col divide-y divide-border rounded-xl bg-card shadow-sm" lang={lang}>
            {snap.ingredients.map((ing) => (
              <li key={ing.id} className={cn('flex flex-wrap justify-between gap-2 p-3', peek.includes(ing) && 'bg-accent text-accent-foreground')}>
                <span className="font-semibold">{ing.name_display}</span>
                <span>{ing.quantity_original}</span>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}

function StepTimer({ seconds, stepNumber }: { seconds: number; stepNumber: number }) {
  const { t } = useTranslation();
  const [left, setLeft] = React.useState(seconds);
  const [running, setRunning] = React.useState(false);
  const [done, setDone] = React.useState(false);
  React.useEffect(() => {
    if (!running) return;
    const end = Date.now() + left * 1000;
    const id = setInterval(() => {
      const l = Math.max(0, Math.round((end - Date.now()) / 1000));
      setLeft(l);
      if (l === 0) {
        setRunning(false);
        setDone(true);
        navigator.vibrate?.([300, 150, 300]);
      }
    }, 250);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);
  const mm = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border-2 border-primary p-4">
      <TimerIcon className="size-6 text-primary-strong" aria-hidden />
      <p role="timer" aria-label={t('cook.timer')} className="font-mono text-3xl tabular-nums">
        {mm}
      </p>
      <Button size="kitchen" variant={running ? 'outline' : 'default'} onClick={() => setRunning((r) => !r)} disabled={left === 0}>
        {running ? <Pause aria-hidden /> : <Play aria-hidden />}
        {running ? t('cook.pause') : t('cook.startTimer')}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('cook.resetTimer')}
        onClick={() => {
          setRunning(false);
          setDone(false);
          setLeft(seconds);
        }}
      >
        <RotateCcw aria-hidden />
      </Button>
      {/* Only the end of a timer is announced, never the ticking. */}
      <p role="alert" className="w-full font-semibold">
        {done ? t('cook.timeUp', { n: stepNumber }) : ''}
      </p>
    </div>
  );
}

function StepAudio({ step, load }: { step: DraftStep; load: (mediaId: string) => Promise<Blob> }) {
  const { t } = useTranslation();
  const ref = React.useRef<HTMLAudioElement>(null);
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [speed, setSpeed] = React.useState<number>(() => readJson(AUDIO_SPEED_KEY, 1));
  const [trim, setTrim] = React.useState<{ start: number; end: number }>(() => readJson(TRIM_KEY(step.id), { start: 0, end: 0 }));
  const start = Math.max(0, (step.audio_start_sec ?? 0) + trim.start);
  const end = step.audio_end_sec != null ? Math.max(start + 1, step.audio_end_sec + trim.end) : null;

  React.useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  React.useEffect(() => {
    if (ref.current) ref.current.playbackRate = speed;
  }, [speed, url]);

  const play = async () => {
    let u = url;
    if (!u) {
      try {
        u = URL.createObjectURL(await load(step.audio_media_id!));
        setUrl(u);
      } catch {
        setFailed(true);
        return;
      }
    }
    requestAnimationFrame(() => {
      const a = ref.current;
      if (!a) return;
      a.currentTime = start;
      a.playbackRate = speed;
      try {
        void Promise.resolve(a.play()).catch(() => {});
      } catch {
        /* autoplay blocked: the controls are right there */
      }
    });
  };

  const nudge = (which: 'start' | 'end', d: number) => {
    const next = { ...trim, [which]: Math.max(-30, Math.min(30, trim[which] + d)) };
    setTrim(next);
    writeJson(TRIM_KEY(step.id), next);
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-sunken p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="kitchen" variant="secondary" onClick={() => void play()}>
          <Volume2 aria-hidden />
          {t('cook.hearStep')}
        </Button>
        <label className="flex items-center gap-2">
          <span>{t('cook.speed')}</span>
          <select
            className="min-h-12 rounded-lg border-2 border-input bg-card px-3"
            value={speed}
            onChange={(e) => {
              const v = Number(e.target.value);
              setSpeed(v);
              writeJson(AUDIO_SPEED_KEY, v);
            }}
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
        </label>
      </div>
      {url && (
        <audio
          ref={ref}
          src={url}
          controls
          className="w-full"
          aria-label={t('cook.stepAudio', { n: step.step_number })}
          onTimeUpdate={(e) => {
            if (end != null && e.currentTarget.currentTime >= end) e.currentTarget.pause();
          }}
        />
      )}
      {failed && <p className="text-destructive">{t('cook.audioFailed')}</p>}
      <details>
        <summary className="min-h-12 cursor-pointer py-3 font-semibold">{t('cook.adjustClip')}</summary>
        <div className="flex flex-wrap gap-4">
          {(['start', 'end'] as const).map((w) => (
            <div key={w} className="flex items-center gap-2" role="group" aria-label={t(w === 'start' ? 'cook.clipStart' : 'cook.clipEnd')}>
              <span className="font-semibold">{t(w === 'start' ? 'cook.clipStart' : 'cook.clipEnd')}</span>
              <Button size="sm" variant="outline" onClick={() => nudge(w, -2)} aria-label={t('cook.earlier', { what: t(w === 'start' ? 'cook.clipStart' : 'cook.clipEnd') })}>
                −2s
              </Button>
              <span className="w-12 text-center font-mono tabular-nums" data-testid={`trim-${w}`}>
                {trim[w] > 0 ? `+${trim[w]}` : trim[w]}s
              </span>
              <Button size="sm" variant="outline" onClick={() => nudge(w, 2)} aria-label={t('cook.later', { what: t(w === 'start' ? 'cook.clipStart' : 'cook.clipEnd') })}>
                +2s
              </Button>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
