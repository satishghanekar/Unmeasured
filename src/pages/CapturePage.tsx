/**
 * Capture Studio (SPEC §3, Phase 2). Three steps:
 *   1. Who and what: recording yourself, or helping a Keeper (Archivist-Assisted mode).
 *   2. Consent and AI disclosure, logged in `consents` before any audio is taken.
 *   3. The studio: record, import WhatsApp voice notes, or scan up to 5 handwritten pages,
 *      then "Write up this recipe".
 * Everything is saved on the device first and uploaded by the outbox, so it works offline.
 */
import { AudioLines, Camera, FileAudio, Lock, Mic, ScanText, Square, Trash2, Upload } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useSession } from '../auth/session';
import { Page, PageHeader } from '../components/PageHeader';
import { UploadsStatus } from '../components/UploadsStatus';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import type { CaptureDraft, CaptureMode, CapturePart } from '../db/cache';
import { getDb } from '../db/cache';
import { LANGUAGE_NAMES, UI_LANGS, type UiLang } from '../i18n';
import { cn } from '../lib/utils';
import { recordingSupported } from '../services/audioRecorder';
import {
  activeDraft,
  addScanPage,
  discardCapture,
  discardSession,
  finalizeSession,
  findInterrupted,
  importAudioFile,
  MAX_SCAN_PAGES,
  startCapture,
  submitDraft,
  type InterruptedRecording,
} from '../services/capture';
import { clearRecorderError, startRecording, stopRecording, useRecorder } from '../services/recorderStore';

interface SetupValues {
  mode: CaptureMode;
  cookName: string;
  title: string;
  languages: string[];
}

export function CapturePage() {
  const { t } = useTranslation();
  const session = useSession();
  const vaultId = session.activeVault?.id ?? null;
  const [draft, setDraft] = React.useState<CaptureDraft | null | undefined>(undefined);
  const [setup, setSetup] = React.useState<SetupValues | null>(null);

  const reload = React.useCallback(async () => {
    if (!vaultId) return;
    try {
      setDraft((await activeDraft(vaultId)) ?? null);
    } catch {
      setDraft(null);
    }
  }, [vaultId]);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  if (!session.can('recipe.capture')) {
    return (
      <Page>
        <PageHeader title={t('capture.title')} />
        <Card className="mt-8 flex flex-col items-center gap-4 p-8 text-center">
          <span className="flex size-20 items-center justify-center rounded-full bg-accent text-accent-foreground">
            <Lock className="size-9" aria-hidden />
          </span>
          <p className="max-w-md text-lg">{t('capture.learnerBlocked')}</p>
        </Card>
      </Page>
    );
  }

  return (
    <Page>
      <RecoveryBanner onRecovered={reload} />
      {draft === undefined ? (
        <p role="status" className="mt-8 text-muted-foreground">
          {t('common.loading')}
        </p>
      ) : draft ? (
        <Studio draft={draft} onChange={reload} />
      ) : setup ? (
        <ConsentStep
          values={setup}
          onBack={() => setSetup(null)}
          onConfirm={async () => {
            if (!vaultId) return;
            const d = await startCapture({ vaultId, ...setup });
            setSetup(null);
            setDraft(d);
          }}
        />
      ) : (
        <SetupStep onDone={setSetup} defaultLang={session.activeVault?.ui_language ?? 'en'} />
      )}
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Step 1: who and what
// ---------------------------------------------------------------------------
function SetupStep({ onDone, defaultLang }: { onDone: (v: SetupValues) => void; defaultLang: UiLang }) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = React.useState<CaptureMode>('keeper');
  const [cookName, setCookName] = React.useState('');
  const [title, setTitle] = React.useState('');
  const initialLang = (UI_LANGS as readonly string[]).includes(i18n.language) ? i18n.language : defaultLang;
  const [languages, setLanguages] = React.useState<string[]>([initialLang]);
  const [showErrors, setShowErrors] = React.useState(false);
  const cookMissing = !cookName.trim();
  const langMissing = languages.length === 0;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (cookMissing || langMissing) {
      setShowErrors(true);
      return;
    }
    onDone({ mode, cookName, title, languages });
  };

  return (
    <>
      <PageHeader title={t('capture.title')} description={t('capture.setup.body')} />
      <form className="mt-6 flex flex-col gap-6" onSubmit={submit} noValidate>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-lg font-semibold">{t('capture.setup.modeLabel')}</legend>
          {(['keeper', 'self'] as const).map((m) => (
            <label
              key={m}
              className={cn(
                'flex cursor-pointer gap-3 rounded-xl border-2 bg-card p-4 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring',
                mode === m ? 'border-primary' : 'border-border',
              )}
            >
              <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="mt-1 size-5 accent-[var(--primary)]" />
              <span>
                <span className="block font-semibold">{t(m === 'keeper' ? 'capture.setup.modeKeeper' : 'capture.setup.modeSelf')}</span>
                <span className="block text-muted-foreground">{t(m === 'keeper' ? 'capture.setup.modeKeeperDesc' : 'capture.setup.modeSelfDesc')}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="flex flex-col gap-2">
          <Label htmlFor="cook-name">{t(mode === 'keeper' ? 'capture.setup.keeperNameLabel' : 'capture.setup.selfNameLabel')}</Label>
          <Input
            id="cook-name"
            value={cookName}
            onChange={(e) => setCookName(e.target.value)}
            placeholder={t('capture.setup.cookPlaceholder')}
            autoComplete="off"
            aria-invalid={showErrors && cookMissing}
            aria-describedby={showErrors && cookMissing ? 'cook-name-error' : undefined}
          />
          {showErrors && cookMissing && (
            <p id="cook-name-error" className="text-sm font-semibold text-destructive">
              {t('capture.setup.cookRequired')}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="dish">{t('capture.setup.dishLabel')}</Label>
          <Input id="dish" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('capture.setup.dishPlaceholder')} autoComplete="off" aria-describedby="dish-help" />
          <p id="dish-help" className="text-sm text-muted-foreground">
            {t('capture.setup.dishHelp')}
          </p>
        </div>

        <fieldset className="flex flex-col gap-2" aria-describedby={showErrors && langMissing ? 'lang-error' : 'lang-help'}>
          <legend className="mb-1 font-semibold">{t('capture.setup.languagesLabel')}</legend>
          <p id="lang-help" className="text-sm text-muted-foreground">
            {t('capture.setup.languagesHelp')}
          </p>
          <div className="flex flex-wrap gap-2">
            {UI_LANGS.map((l) => {
              const on = languages.includes(l);
              return (
                <label
                  key={l}
                  lang={l}
                  className={cn(
                    'flex min-h-12 cursor-pointer items-center gap-2 rounded-full border-2 px-4 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring',
                    on ? 'border-primary bg-accent text-accent-foreground' : 'border-border bg-card',
                  )}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => setLanguages((cur) => (on ? cur.filter((x) => x !== l) : [...cur, l]))}
                    className="size-5 accent-[var(--primary)]"
                  />
                  {LANGUAGE_NAMES[l]}
                </label>
              );
            })}
          </div>
          {showErrors && langMissing && (
            <p id="lang-error" className="text-sm font-semibold text-destructive">
              {t('capture.setup.languagesRequired')}
            </p>
          )}
        </fieldset>

        <Button type="submit" size="lg" className="self-start">
          {t('capture.setup.continue')}
        </Button>
      </form>
    </>
  );
}

// ---------------------------------------------------------------------------
// Step 2: consent + third-party AI disclosure (App Store 5.1.1 / 5.1.2)
// ---------------------------------------------------------------------------
function ConsentStep({ values, onBack, onConfirm }: { values: SetupValues; onBack: () => void; onConfirm: () => Promise<void> }) {
  const { t } = useTranslation();
  const [agreed, setAgreed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const cook = values.cookName.trim();
  const keeper = values.mode === 'keeper';

  return (
    <>
      <PageHeader title={t(keeper ? 'capture.consent.keeperTitle' : 'capture.consent.selfTitle')} />
      <div className="mt-6 flex flex-col gap-5">
        {keeper && (
          <Card className="p-5">
            <p className="mb-3 text-muted-foreground">{t('capture.consent.keeperIntro', { cook })}</p>
            <blockquote className="border-l-4 border-primary pl-4 text-lg leading-relaxed">{t('capture.consent.keeperStatement', { cook })}</blockquote>
          </Card>
        )}
        <Card className="p-5">
          <h2 className="mb-2 text-xl font-semibold">{t('capture.consent.aiTitle')}</h2>
          <ul className="flex list-disc flex-col gap-2 pl-5">
            <li>{t('capture.consent.aiSent')}</li>
            <li>{t('capture.consent.aiDeleted')}</li>
            <li>{t('capture.consent.aiCheck')}</li>
            <li>{t('capture.consent.aiStored')}</li>
          </ul>
        </Card>
        <label className="flex cursor-pointer items-start gap-3 rounded-xl border-2 border-border bg-card p-4 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 size-5 shrink-0 accent-[var(--primary)]" />
          <span className="font-semibold">{t(keeper ? 'capture.consent.keeperAgree' : 'capture.consent.selfAgree', { cook })}</span>
        </label>
        {failed && (
          <p role="alert" className="font-semibold text-destructive">
            {t('capture.consent.failed')}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <Button
            size="lg"
            disabled={!agreed || busy}
            onClick={async () => {
              setBusy(true);
              setFailed(false);
              try {
                await onConfirm();
              } catch {
                setFailed(true);
                setBusy(false);
              }
            }}
          >
            {t('capture.consent.start')}
          </Button>
          <Button size="lg" variant="ghost" onClick={onBack} disabled={busy}>
            {t('common.back')}
          </Button>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Step 3: the studio
// ---------------------------------------------------------------------------
type Tab = 'record' | 'notes' | 'scan';
const TABS: { id: Tab; icon: typeof Mic }[] = [
  { id: 'record', icon: Mic },
  { id: 'notes', icon: FileAudio },
  { id: 'scan', icon: ScanText },
];

function Studio({ draft, onChange }: { draft: CaptureDraft; onChange: () => Promise<void> }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const recorder = useRecorder();
  const [tab, setTab] = React.useState<Tab>('record');
  const [announce, setAnnounce] = React.useState('');
  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const tabRefs = React.useRef<Record<Tab, HTMLButtonElement | null>>({ record: null, notes: null, scan: null });
  const busyHere = recorder.status !== 'idle' && recorder.recipeId === draft.recipe_id;
  const scans = draft.parts.filter((p) => p.kind === 'scan_ocr_page').length;

  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : (i + dir + TABS.length) % TABS.length;
    setTab(TABS[next]!.id);
    tabRefs.current[TABS[next]!.id]?.focus();
  };

  const submit = async () => {
    setSubmitting(true);
    await submitDraft((await getDb().capture_drafts.get(draft.recipe_id)) ?? draft);
    navigate('/vault', { state: { submitted: draft.recipe_id } });
  };

  return (
    <>
      <PageHeader
        title={draft.title || t('capture.studio.untitled')}
        description={t(draft.mode === 'keeper' ? 'capture.studio.withKeeper' : 'capture.studio.bySelf', { cook: draft.cook_name })}
      />
      <UploadsStatus className="mt-3" />

      <div role="tablist" aria-label={t('capture.studio.tabsLabel')} className="mt-6 grid grid-cols-3 gap-1 rounded-xl bg-sunken p-1">
        {TABS.map(({ id, icon: Icon }, i) => (
          <button
            key={id}
            ref={(el) => {
              tabRefs.current[id] = el;
            }}
            role="tab"
            id={`tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(e) => onTabKey(e, i)}
            className={cn(
              'flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg px-2 py-2 text-sm font-semibold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring sm:flex-row sm:text-base',
              tab === id ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="size-5" aria-hidden />
            {t(`capture.studio.tab.${id}`)}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="mt-4">
        {tab === 'record' && <RecordPanel draft={draft} onSaved={(msg) => (setAnnounce(msg), void onChange())} />}
        {tab === 'notes' && <NotesPanel draft={draft} onAdded={(msg) => (setAnnounce(msg), void onChange())} />}
        {tab === 'scan' && <ScanPanel draft={draft} scans={scans} onAdded={(msg) => (setAnnounce(msg), void onChange())} />}
      </div>

      {/* Results of the cook's own actions only; chunk saves never speak (SPEC §3). */}
      <p role="status" className="sr-only" data-testid="capture-announcer">
        {announce}
      </p>

      <PartsList parts={draft.parts} />

      <div className="mt-8 flex flex-col gap-3 border-t border-border pt-6">
        <Button size="kitchen" disabled={draft.parts.length === 0 || busyHere || submitting} onClick={() => void submit()} className="self-stretch sm:self-start">
          <AudioLines aria-hidden />
          {t('capture.studio.writeUp')}
        </Button>
        <p className="text-sm text-muted-foreground">{t(draft.parts.length === 0 ? 'capture.studio.writeUpEmpty' : 'capture.studio.writeUpHelp')}</p>
        <Button variant="ghost" className="self-start" disabled={busyHere || submitting} onClick={() => setConfirmDiscard(true)}>
          <Trash2 aria-hidden />
          {t('capture.studio.discard')}
        </Button>
      </div>

      <Dialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <DialogContent closeLabel={t('common.close')}>
          <DialogTitle>{t('capture.studio.discardTitle')}</DialogTitle>
          <DialogDescription>{t('capture.studio.discardBody')}</DialogDescription>
          <div className="mt-4 flex flex-wrap gap-3">
            <Button
              variant="destructive"
              onClick={async () => {
                await discardCapture(draft.recipe_id);
                setConfirmDiscard(false);
                await onChange();
              }}
            >
              {t('capture.studio.discardYes')}
            </Button>
            <Button variant="ghost" onClick={() => setConfirmDiscard(false)}>
              {t('capture.studio.keep')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function RecordPanel({ draft, onSaved }: { draft: CaptureDraft; onSaved: (msg: string) => void }) {
  const { t } = useTranslation();
  const rec = useRecorder();
  const supported = recordingSupported();
  const elsewhere = rec.status !== 'idle' && rec.recipeId !== draft.recipe_id;
  const recording = rec.status === 'recording' && rec.recipeId === draft.recipe_id;
  const busy = rec.status === 'starting' || rec.status === 'saving';
  const recordedCount = draft.parts.filter((p) => p.source === 'recorded' || p.source === 'recovered').length;

  const toggle = async () => {
    if (recording) {
      const part = await stopRecording(t('capture.studio.partRecorded', { n: recordedCount + 1 }));
      if (part) onSaved(t('capture.studio.saved'));
      return;
    }
    clearRecorderError();
    await startRecording({
      recipeId: draft.recipe_id,
      vaultId: draft.vault_id,
      segmentIndex: draft.parts.filter((p) => p.kind === 'audio_segment').length,
      label: '',
    });
  };

  if (!supported) {
    return <p className="rounded-xl bg-sunken p-4">{t('capture.studio.unsupported')}</p>;
  }

  return (
    <Card className="flex flex-col items-center gap-4 p-6 text-center">
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={elsewhere || busy}
        aria-pressed={recording}
        className={cn(
          'flex size-28 items-center justify-center rounded-full text-primary-foreground shadow-md transition-transform focus-visible:outline-4 focus-visible:outline-offset-4 focus-visible:outline-ring disabled:opacity-55 md:size-32',
          recording ? 'bg-destructive' : 'bg-primary hover:bg-primary-strong',
        )}
      >
        {recording ? <Square className="size-10" aria-hidden fill="currentColor" /> : <Mic className="size-12" aria-hidden />}
        <span className="sr-only">{t(recording ? 'capture.studio.stop' : 'capture.studio.start')}</span>
      </button>
      <p className="text-lg font-semibold" aria-hidden>
        {t(recording ? 'capture.studio.stop' : rec.status === 'saving' ? 'capture.studio.saving' : 'capture.studio.start')}
      </p>
      {recording && rec.startedAt && <Timer startedAt={rec.startedAt} />}
      <p className="max-w-md text-muted-foreground">{t(elsewhere ? 'capture.studio.recordingElsewhere' : recording ? 'capture.studio.recordingHelp' : 'capture.studio.recordHelp')}</p>
      {rec.error && (
        <p role="alert" className="font-semibold text-destructive">
          {t(`capture.studio.error.${rec.error}`)}
        </p>
      )}
    </Card>
  );
}

function Timer({ startedAt }: { startedAt: number }) {
  const { t } = useTranslation();
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.floor((now - startedAt) / 1000));
  const text = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  // role=timer is not announced continuously; screen-reader users can query it.
  return (
    <p role="timer" aria-label={t('capture.studio.elapsed')} className="font-mono text-3xl tabular-nums">
      {text}
    </p>
  );
}

function FilePicker({ id, accept, multiple, capture, label, icon: Icon, onFiles, disabled }: {
  id: string;
  accept: string;
  multiple?: boolean;
  capture?: 'environment';
  label: string;
  icon: typeof Mic;
  onFiles: (files: File[]) => void;
  disabled?: boolean;
}) {
  return (
    <>
      <input
        id={id}
        type="file"
        accept={accept}
        multiple={multiple}
        capture={capture}
        disabled={disabled}
        className="peer sr-only"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
      <label
        htmlFor={id}
        className={cn(
          'inline-flex min-h-14 cursor-pointer items-center justify-center gap-2 rounded-lg bg-primary px-6 text-lg font-semibold text-primary-foreground hover:bg-primary-strong peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring',
          disabled && 'pointer-events-none opacity-55',
        )}
      >
        <Icon className="size-5" aria-hidden />
        {label}
      </label>
    </>
  );
}

function NotesPanel({ draft, onAdded }: { draft: CaptureDraft; onAdded: (msg: string) => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = React.useState(false);
  return (
    <Card className="flex flex-col items-start gap-4 p-6">
      <p>{t('capture.studio.notesHelp')}</p>
      <FilePicker
        id="voice-notes"
        accept="audio/*,.ogg,.opus,.m4a,.mp3,.webm,.wav"
        multiple
        label={t('capture.studio.chooseNotes')}
        icon={Upload}
        disabled={busy}
        onFiles={async (files) => {
          setBusy(true);
          let added = 0;
          let rejected = 0;
          for (const f of files) {
            const part = await importAudioFile(draft, f).catch(() => null);
            if (part) added++;
            else rejected++;
          }
          setBusy(false);
          onAdded([added && t('capture.studio.notesAdded', { count: added }), rejected && t('capture.studio.notesRejected', { count: rejected })].filter(Boolean).join(' '));
        }}
      />
    </Card>
  );
}

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

function ScanPanel({ draft, scans, onAdded }: { draft: CaptureDraft; scans: number; onAdded: (msg: string) => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = React.useState(false);
  const full = scans >= MAX_SCAN_PAGES;
  return (
    <Card className="flex flex-col items-start gap-4 p-6">
      <p>{t('capture.studio.scanHelp', { max: MAX_SCAN_PAGES })}</p>
      <p className="text-sm text-muted-foreground">{t('capture.studio.scanCount', { count: scans, max: MAX_SCAN_PAGES })}</p>
      <FilePicker
        id="scan-pages"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        capture="environment"
        multiple
        label={t('capture.studio.takePhoto')}
        icon={Camera}
        disabled={busy || full}
        onFiles={async (files) => {
          setBusy(true);
          let added = 0;
          let rejected = 0;
          let overflow = 0;
          for (const f of files) {
            if (!IMAGE_TYPES.has(f.type)) {
              rejected++;
              continue;
            }
            const part = await addScanPage(draft, f, t('capture.studio.pageLabel', { n: scans + added + 1 }));
            if (part) added++;
            else overflow++;
          }
          setBusy(false);
          onAdded(
            [added && t('capture.studio.scanAdded', { count: added }), rejected && t('capture.studio.scanRejected', { count: rejected }), overflow && t('capture.studio.scanFull', { max: MAX_SCAN_PAGES })]
              .filter(Boolean)
              .join(' '),
          );
        }}
      />
      {full && <p className="font-semibold">{t('capture.studio.scanFull', { max: MAX_SCAN_PAGES })}</p>}
    </Card>
  );
}

function formatDuration(sec: number | null): string | null {
  if (sec == null) return null;
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function PartsList({ parts }: { parts: CapturePart[] }) {
  const { t } = useTranslation();
  return (
    <section className="mt-8" aria-labelledby="parts-heading">
      <h2 id="parts-heading" className="text-xl font-semibold">
        {t('capture.studio.partsTitle', { count: parts.length })}
      </h2>
      {parts.length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t('capture.studio.partsEmpty')}</p>
      ) : (
        <ol className="mt-3 flex flex-col gap-2">
          {parts.map((p) => {
            const Icon = p.kind === 'scan_ocr_page' ? ScanText : p.source === 'imported' ? FileAudio : Mic;
            const d = formatDuration(p.duration_sec);
            return (
              <li key={p.media_id} className="flex items-center gap-3 rounded-lg bg-card p-3 shadow-sm">
                <Icon className="size-5 shrink-0 text-primary-strong" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                <span className="text-sm text-muted-foreground">{t(`capture.studio.source.${p.source}`)}</span>
                {d && <span className="font-mono text-sm tabular-nums text-muted-foreground">{d}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Crash recovery: a previous tab died mid-recording.
// ---------------------------------------------------------------------------
function RecoveryBanner({ onRecovered }: { onRecovered: () => Promise<void> }) {
  const { t } = useTranslation();
  const rec = useRecorder();
  const [found, setFound] = React.useState<InterruptedRecording[]>([]);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (rec.status !== 'idle') return;
    let alive = true;
    findInterrupted(rec.sessionId)
      .then((f) => alive && setFound(f))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [rec.status, rec.sessionId]);

  if (found.length === 0) return null;
  const item = found[0]!;
  const done = async () => {
    setFound((f) => f.slice(1));
    setBusy(false);
    await onRecovered();
  };
  return (
    <div role="region" aria-labelledby="recovery-title" className="mb-6 rounded-xl border-2 border-primary bg-accent p-5 text-accent-foreground">
      <h2 id="recovery-title" className="text-lg font-semibold">
        {t('capture.recovery.title')}
      </h2>
      <p className="mt-1">{t('capture.recovery.body', { minutes: Math.max(1, Math.round(item.approxSec / 60)) })}</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await finalizeSession(item.session.sessionId, { source: 'recovered', label: t('capture.recovery.label') }).catch(() => {});
            await done();
          }}
        >
          {t('capture.recovery.keep')}
        </Button>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await discardSession(item.session.sessionId);
            await done();
          }}
        >
          {t('capture.recovery.discard')}
        </Button>
      </div>
    </div>
  );
}
