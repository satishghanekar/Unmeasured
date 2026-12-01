/**
 * Review & Clarify (SPEC §3, Phase 3): iPad 55/45 split, stacked on phones.
 * Left: the structured draft with provenance on every field, plus the allergen check.
 * Right: up to 3 questions for the cook, other gaps, and the source recordings/scans.
 *
 * Saving is compare-and-swap (save_draft). If someone else saved first, a three-way
 * merge keeps everyone's work: changes only one side made go in automatically, and
 * the Diff dialog asks only about parts both people changed.
 */
import { Check, Plus, Send, Trash2 } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useSession } from '../auth/session';
import { Page, PageHeader } from '../components/PageHeader';
import { ProvenanceBadge } from '../components/Provenance';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import type { RecipeDetail, RecipeMediaInfo } from '../data/types';
import { fieldHash } from '../lib/pgJson';
import { cn } from '../lib/utils';
import {
  addIngredient,
  ALLERGENS,
  applyClarification,
  clarificationPatch,
  editIngredient,
  editStepInstruction,
  getPath,
  pendingCount,
  publishBlockers,
  removeIngredient,
  setAllergens,
  setTitle,
  verifyIngredient,
  verifyStep,
  type ClarifyAnswer,
} from '../review/draftOps';
import { mergeDrafts, resolveConflicts, type Choice, type MergeResult, type UnitKey } from '../review/merge';
import type { DraftClarifyingQuestion, RecipeDraft } from '../schemas/draft';

type SaveState = 'idle' | 'saving' | 'saved' | 'failed' | 'merged';

export function ReviewPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { repo, can } = useSession();
  const navigate = useNavigate();
  const [detail, setDetail] = React.useState<RecipeDetail | null | undefined>(undefined);
  const [base, setBase] = React.useState<RecipeDraft | null>(null);
  const [mine, setMine] = React.useState<RecipeDraft | null>(null);
  const [version, setVersion] = React.useState(0);
  const [save, setSave] = React.useState<SaveState>('idle');
  const [conflict, setConflict] = React.useState<{ result: MergeResult; theirsVersion: number; theirs: RecipeDraft; then?: 'publish' } | null>(null);
  const [announce, setAnnounce] = React.useState('');
  const [publishing, setPublishing] = React.useState(false);
  const [publishError, setPublishError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    const d = await repo.getRecipe(id).catch(() => null);
    setDetail(d);
    setBase(d?.draft ?? null);
    setMine(d?.draft ?? null);
    setVersion(d?.draft_version ?? 0);
  }, [repo, id]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const dirty = !!mine && !!base && mine !== base;
  const edit = (fn: (d: RecipeDraft) => RecipeDraft) => {
    setMine((m) => (m ? fn(m) : m));
    setSave('idle');
    setPublishError(null);
  };

  /** Save; on conflict merge, and only ask about overlapping changes. Returns the saved version or null. */
  const doSave = async (draft: RecipeDraft, expected: number, then?: 'publish'): Promise<number | null> => {
    setSave('saving');
    try {
      const r = await repo.saveDraft(id, expected, draft);
      if (r.ok) {
        setBase(draft);
        setMine(draft);
        setVersion(r.draft_version);
        setSave('saved');
        return r.draft_version;
      }
      const result = mergeDrafts(base!, draft, r.draft);
      if (result.conflicts.length === 0) {
        const again = await repo.saveDraft(id, r.draft_version, result.merged);
        if (again.ok) {
          setBase(result.merged);
          setMine(result.merged);
          setVersion(again.draft_version);
          setSave('merged');
          setAnnounce(t('review.merged'));
          return again.draft_version;
        }
        // Raced again: fall through to asking, against the newest server copy.
        setBase(r.draft);
        setConflict({ result: mergeDrafts(base!, draft, again.draft), theirsVersion: again.draft_version, theirs: again.draft, then });
        setSave('idle');
        return null;
      }
      setConflict({ result, theirsVersion: r.draft_version, theirs: r.draft, then });
      setSave('idle');
      return null;
    } catch {
      setSave('failed');
      return null;
    }
  };

  const publish = async (expectedOverride?: number) => {
    if (!mine) return;
    setPublishing(true);
    setPublishError(null);
    let v: number | null = expectedOverride ?? version;
    if (expectedOverride === undefined && dirty) v = await doSave(mine, version, 'publish');
    if (v == null) return setPublishing(false);
    try {
      const r = await repo.publishRecipe(id, v);
      if (!r.ok) {
        setConflict({ result: mergeDrafts(base!, mine, r.draft), theirsVersion: r.draft_version, theirs: r.draft, then: 'publish' });
        return setPublishing(false);
      }
      void repo.romanizeRevision(id, r.revision_number).catch(() => {});
      navigate(`/recipes/${id}`, { state: { published: true } });
    } catch {
      setPublishError(t('review.allergens.needed'));
      setPublishing(false);
    }
  };

  if (!can('recipe.editDraft')) {
    return (
      <Page>
        <PageHeader title={t('review.title')} />
        <p className="mt-6">{t('review.learnerBlocked')}</p>
        <Link to={`/recipes/${id}`} className="mt-4 inline-block font-semibold">
          {t('recipe.back')}
        </Link>
      </Page>
    );
  }
  if (detail === undefined) {
    return (
      <Page>
        <p role="status" className="text-muted-foreground">
          {t('recipe.loading')}
        </p>
      </Page>
    );
  }
  if (!detail || !mine) {
    return (
      <Page>
        <PageHeader title={detail?.title || t('review.title')} />
        <p className="mt-6">{detail ? t('review.noDraft') : t('recipe.notFound')}</p>
        <Link to="/vault" className="mt-4 inline-block font-semibold">
          {t('recipe.back')}
        </Link>
      </Page>
    );
  }

  const pending = pendingCount(mine);
  const blockers = publishBlockers(mine);
  const lang = mine.original_languages[0] ?? undefined;

  return (
    <Page wide>
      <PageHeader
        title={t('review.title')}
        description={
          <>
            <span lang={lang}>{mine.title || detail.title}</span>
            {detail.cook_name ? ` · ${t('recipe.byCook', { cook: detail.cook_name })}` : ''}
          </>
        }
      />
      <p className="mt-2 max-w-2xl text-muted-foreground">{t('review.intro')}</p>

      <div className="sticky top-0 z-10 -mx-4 mt-4 flex flex-wrap items-center gap-3 border-b border-border bg-background/95 px-4 py-3 backdrop-blur md:-mx-8 md:px-8">
        <p className={cn('font-semibold', pending ? 'text-pending' : 'text-verified')}>{pending ? t('review.toCheck', { count: pending }) : t('review.allChecked')}</p>
        <span className="text-sm text-muted-foreground" aria-hidden>
          {save === 'saving' ? t('review.saving') : dirty ? t('review.unsaved') : save === 'saved' || save === 'merged' ? t('review.saved') : ''}
        </span>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" disabled={!dirty || save === 'saving'} onClick={() => void doSave(mine, version)}>
            {t('review.save')}
          </Button>
          <Button disabled={blockers.length > 0 || publishing || save === 'saving'} onClick={() => void publish()} aria-describedby="publish-help">
            <Send aria-hidden />
            {publishing ? t('review.publishing') : t('review.publish')}
          </Button>
        </div>
        <p id="publish-help" className="w-full text-sm text-muted-foreground">
          {blockers.includes('empty') ? t('review.publishEmpty') : blockers.includes('allergens') ? t('review.allergens.needed') : ''}
        </p>
      </div>
      {(save === 'failed' || publishError) && (
        <p role="alert" className="mt-3 font-semibold text-destructive">
          {publishError ?? t('review.saveFailed')}
        </p>
      )}
      <p role="status" className="sr-only" data-testid="review-announcer">
        {announce}
      </p>

      <div className="mt-6 grid gap-8 md:grid-cols-[55fr_45fr]">
        <div className="flex min-w-0 flex-col gap-8">
          <div className="flex flex-col gap-2">
            <Label htmlFor="recipe-title">{t('review.titleLabel')}</Label>
            <Input id="recipe-title" lang={lang} value={mine.title} onChange={(e) => edit((d) => setTitle(d, e.target.value))} />
          </div>
          <IngredientsEditor draft={mine} lang={lang} edit={edit} />
          <StepsEditor draft={mine} lang={lang} edit={edit} />
          <AllergenCheck draft={mine} edit={edit} />
        </div>
        <aside className="flex min-w-0 flex-col gap-8" aria-label={t('review.questions')}>
          <Questions
            draft={mine}
            base={base!}
            lang={lang}
            onAnswer={async (q, a) => {
              // Field-level patches: only conflict if *that* field changed since we loaded it.
              const patch = clarificationPatch(base!, q, a, () => crypto.randomUUID());
              const r1 = await repo.patchDraftField(id, patch.path, fieldHash(getPath(base!, patch.path)), patch.value);
              const nextQs = base!.clarifying_questions.filter((x) => x.id !== q.id);
              const r2 = r1.ok ? await repo.patchDraftField(id, 'clarifying_questions', fieldHash(base!.clarifying_questions), nextQs) : r1;
              if (!r1.ok || !r2.ok) {
                setAnnounce(t('review.answerConflict'));
                if (!dirty) await load();
                return false;
              }
              setBase((b) => (b ? applyClarification(b, q, patch) : b));
              setMine((m) => (m ? applyClarification(m, q, patch) : m));
              setVersion(r2.draft_version);
              setAnnounce(t('review.answerSaved'));
              return true;
            }}
          />
          {mine.additional_gaps.length > 0 && (
            <section aria-labelledby="gaps-h">
              <h2 id="gaps-h" className="text-xl font-semibold">
                {t('review.gaps')}
              </h2>
              <ul className="mt-2 list-disc pl-5" lang={lang}>
                {mine.additional_gaps.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </section>
          )}
          <Sources media={detail.media} />
        </aside>
      </div>

      {conflict && (
        <ConflictDialog
          result={conflict.result}
          onCancel={() => setConflict(null)}
          onResolve={async (choices) => {
            const resolved = resolveConflicts(conflict.result, choices);
            const { theirs, theirsVersion, then } = conflict;
            setConflict(null);
            setBase(theirs); // the server copy is the new common ancestor
            const v = await doSave(resolved, theirsVersion, then);
            if (v != null && then === 'publish') await publish(v);
            else setPublishing(false);
          }}
        />
      )}
    </Page>
  );
}

// ---------------------------------------------------------------------------
function IngredientsEditor({ draft, lang, edit }: { draft: RecipeDraft; lang?: string; edit: (fn: (d: RecipeDraft) => RecipeDraft) => void }) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="ing-h">
      <h2 id="ing-h" className="text-2xl font-semibold">
        {t('review.ingredients')}
      </h2>
      <ul className="mt-3 flex flex-col gap-3">
        {draft.ingredients.map((ing) => {
          const anyPending = Object.values(ing.provenance).some((p) => p.resolution === 'pending');
          return (
            <li key={ing.id}>
              <Card className={cn('flex flex-col gap-3 p-4', anyPending && 'border-l-4 border-l-pending')}>
                <div className="grid gap-3 sm:grid-cols-[3fr_2fr]">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor={`ing-${ing.id}-name`}>{t('review.nameLabel')}</Label>
                    <Input id={`ing-${ing.id}-name`} lang={lang} value={ing.name_display} onChange={(e) => edit((d) => editIngredient(d, ing.id, { name_display: e.target.value }))} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor={`ing-${ing.id}-qty`}>{t('review.quantityLabel')}</Label>
                    <Input
                      id={`ing-${ing.id}-qty`}
                      lang={lang}
                      value={ing.quantity_original ?? ''}
                      onChange={(e) => edit((d) => editIngredient(d, ing.id, { quantity_original: e.target.value || null }))}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <ProvenanceBadge p={ing.provenance.name} field="name" />
                  <ProvenanceBadge p={ing.provenance.quantity_original} field="quantity" />
                  {ing.quantity_standard_value != null && <ProvenanceBadge p={ing.provenance.quantity_standard} field="standard" />}
                </div>
                {ing.quantity_standard_value != null && (
                  <p className="text-sm text-muted-foreground">
                    ≈ {ing.quantity_standard_value} {ing.unit_standard}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {anyPending && (
                    <Button size="sm" variant="secondary" onClick={() => edit((d) => verifyIngredient(d, ing.id))} aria-label={t('review.looksRightFor', { name: ing.name_display })}>
                      <Check aria-hidden />
                      {t('review.looksRight')}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => edit((d) => removeIngredient(d, ing.id))} aria-label={t('review.removeFor', { name: ing.name_display })}>
                    <Trash2 aria-hidden />
                    {t('review.remove')}
                  </Button>
                </div>
              </Card>
            </li>
          );
        })}
      </ul>
      <Button variant="outline" className="mt-3" onClick={() => edit((d) => addIngredient(d, crypto.randomUUID(), t('review.newIngredient')))}>
        <Plus aria-hidden />
        {t('review.addIngredient')}
      </Button>
    </section>
  );
}

function StepsEditor({ draft, lang, edit }: { draft: RecipeDraft; lang?: string; edit: (fn: (d: RecipeDraft) => RecipeDraft) => void }) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="steps-h">
      <h2 id="steps-h" className="text-2xl font-semibold">
        {t('review.steps')}
      </h2>
      <ol className="mt-3 flex flex-col gap-3">
        {draft.steps.map((s) => {
          const anyPending =
            s.provenance.instruction.resolution === 'pending' || s.provenance.duration?.resolution === 'pending' || s.sensory_cues.some((c) => c.provenance.resolution === 'pending');
          return (
            <li key={s.id}>
              <Card className={cn('flex flex-col gap-3 p-4', anyPending && 'border-l-4 border-l-pending')}>
                <Label htmlFor={`step-${s.id}`}>{t('review.stepLabel', { n: s.step_number })}</Label>
                <textarea
                  id={`step-${s.id}`}
                  lang={lang}
                  rows={3}
                  value={s.instruction_display}
                  onChange={(e) => edit((d) => editStepInstruction(d, s.id, e.target.value))}
                  className="w-full rounded-lg border-2 border-input bg-card px-4 py-2 text-base focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
                />
                <div className="flex flex-wrap gap-1.5">
                  <ProvenanceBadge p={s.provenance.instruction} field="instruction" />
                  {s.provenance.duration && <ProvenanceBadge p={s.provenance.duration} field="duration" />}
                </div>
                {s.sensory_cues.length > 0 && (
                  <div>
                    <h3 className="text-sm font-semibold text-muted-foreground">{t('review.cues')}</h3>
                    <ul className="mt-1 flex flex-col gap-1.5">
                      {s.sensory_cues.map((c) => (
                        <li key={c.id} className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">{t(`recipe.cue.${c.type}`)}:</span>
                          <span lang={lang}>{c.text || '—'}</span>
                          <ProvenanceBadge p={c.provenance} field="cue" />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {anyPending && (
                  <Button size="sm" variant="secondary" className="self-start" onClick={() => edit((d) => verifyStep(d, s.id))} aria-label={t('review.looksRightFor', { name: t('review.stepLabel', { n: s.step_number }) })}>
                    <Check aria-hidden />
                    {t('review.looksRight')}
                  </Button>
                )}
              </Card>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function AllergenCheck({ draft, edit }: { draft: RecipeDraft; edit: (fn: (d: RecipeDraft) => RecipeDraft) => void }) {
  const { t } = useTranslation();
  const confirmed = draft.allergen_review_status === 'confirmed';
  return (
    <section aria-labelledby="allergen-h">
      <Card className={cn('flex flex-col gap-4 p-5', !confirmed && 'border-2 border-pending')}>
        <h2 id="allergen-h" className="text-2xl font-semibold">
          {t('review.allergens.title')}
        </h2>
        <p className="rounded-lg bg-pending-tint p-3 font-semibold text-pending">{t('review.allergens.reminder')}</p>
        <fieldset>
          <legend className="mb-2">{t('review.allergens.help')}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {ALLERGENS.map((a) => {
              const on = draft.confirmed_allergens.includes(a);
              return (
                <label key={a} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border-2 border-border bg-card px-3 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-ring">
                  <input
                    type="checkbox"
                    className="size-5 accent-[var(--primary)]"
                    checked={on}
                    // Changing the list means it hasn't been confirmed any more.
                    onChange={() => edit((d) => setAllergens(d, on ? d.confirmed_allergens.filter((x) => x !== a) : [...d.confirmed_allergens, a], false))}
                  />
                  {t(`allergen.${a}`)}
                </label>
              );
            })}
          </div>
        </fieldset>
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border-2 border-primary bg-card p-3 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-ring">
          <input type="checkbox" className="mt-1 size-5 accent-[var(--primary)]" checked={confirmed} onChange={(e) => edit((d) => setAllergens(d, d.confirmed_allergens, e.target.checked))} />
          <span className="font-semibold">{t('review.allergens.confirm')}</span>
        </label>
        {confirmed && draft.confirmed_allergens.length === 0 && <p className="text-verified">{t('review.allergens.confirmedNone')}</p>}
      </Card>
    </section>
  );
}

function Questions({
  draft,
  base,
  lang,
  onAnswer,
}: {
  draft: RecipeDraft;
  base: RecipeDraft;
  lang?: string;
  onAnswer: (q: DraftClarifyingQuestion, a: ClarifyAnswer) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  // Answer against the saved copy so the field hash matches the server's.
  const qs = base.clarifying_questions.filter((q) => draft.clarifying_questions.some((x) => x.id === q.id)).slice(0, 3);
  return (
    <section aria-labelledby="q-h">
      <h2 id="q-h" className="text-2xl font-semibold">
        {t('review.questions')}
      </h2>
      <p className="mt-1 text-muted-foreground">{t('review.questionsHelp')}</p>
      {qs.length === 0 ? (
        <p className="mt-3">{t('review.noQuestions')}</p>
      ) : (
        <ol className="mt-3 flex flex-col gap-4">
          {qs.map((q) => (
            <li key={q.id}>
              <QuestionCard q={q} lang={lang} onAnswer={onAnswer} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function QuestionCard({ q, lang, onAnswer }: { q: DraftClarifyingQuestion; lang?: string; onAnswer: (q: DraftClarifyingQuestion, a: ClarifyAnswer) => Promise<boolean> }) {
  const { t } = useTranslation();
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const send = async (a: ClarifyAnswer) => {
    setBusy(true);
    await onAnswer(q, a);
    setBusy(false);
  };
  const inputId = `answer-${q.id}`;
  return (
    <Card className="flex flex-col gap-3 p-4">
      <p className="text-lg font-semibold" id={`q-${q.id}`} lang={lang}>
        {q.question}
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-labelledby={`q-${q.id}`}>
        {q.suggested_options.slice(0, 4).map((o) => (
          <Button key={o} size="sm" variant="outline" disabled={busy} onClick={() => void send({ kind: 'answer', text: o })} lang={lang}>
            {o}
          </Button>
        ))}
      </div>
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void send({ kind: 'answer', text: text.trim() });
        }}
      >
        <div className="flex flex-1 flex-col gap-1">
          <Label htmlFor={inputId}>{t('review.otherAnswer')}</Label>
          <Input id={inputId} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <Button type="submit" variant="secondary" disabled={busy || !text.trim()}>
          {t('review.saveAnswer')}
        </Button>
      </form>
      <div>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void send({ kind: 'unknown' })} aria-describedby={`unk-${q.id}`}>
          {t('review.unknown')}
        </Button>
        <p id={`unk-${q.id}`} className="text-sm text-muted-foreground">
          {t('review.unknownHelp')}
        </p>
      </div>
    </Card>
  );
}

function Sources({ media }: { media: RecipeMediaInfo[] }) {
  const { t } = useTranslation();
  const audio = media.filter((m) => m.media_type === 'audio_segment');
  const scans = media.filter((m) => m.media_type === 'scan_ocr_page');
  return (
    <section aria-labelledby="src-h">
      <h2 id="src-h" className="text-2xl font-semibold">
        {t('review.sources')}
      </h2>
      {media.length === 0 ? (
        <p className="mt-2 text-muted-foreground">{t('review.noSources')}</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-3">
          {audio.map((m, i) => (
            <li key={m.id}>
              <MediaItem media={m} label={t('review.audioLabel', { n: i + 1 })} />
            </li>
          ))}
          {scans.map((m, i) => (
            <li key={m.id}>
              <MediaItem media={m} label={t('review.scanLabel', { n: i + 1 })} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Loads media through the Worker on demand (JWT-checked), never via public URLs. */
function MediaItem({ media, label }: { media: RecipeMediaInfo; label: string }) {
  const { t } = useTranslation();
  const { repo } = useSession();
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  const load = async () => {
    try {
      setUrl(URL.createObjectURL(await repo.fetchMedia(media.id)));
    } catch {
      setFailed(true);
    }
  };
  return (
    <Card className="flex flex-col gap-2 p-3">
      <p className="font-semibold">{label}</p>
      {url ? (
        media.media_type === 'scan_ocr_page' ? (
          <img src={url} alt={label} className="max-h-96 w-full rounded-lg object-contain" />
        ) : (
          <audio src={url} controls className="w-full" aria-label={label} />
        )
      ) : (
        <Button size="sm" variant="outline" className="self-start" onClick={() => void load()}>
          {t('review.play', { label })}
        </Button>
      )}
      {failed && <p className="text-sm text-destructive">{t('review.mediaFailed')}</p>}
    </Card>
  );
}

// ---------------------------------------------------------------------------
function describe(v: unknown): string {
  if (v === undefined) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(describe).join(', ');
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('name_display' in o) return [o.name_display, o.quantity_original].filter(Boolean).join(' — ');
    if ('instruction_display' in o) return String(o.instruction_display);
    if ('text' in o) return String(o.text);
    return JSON.stringify(v);
  }
  return String(v);
}

function ConflictDialog({ result, onCancel, onResolve }: { result: MergeResult; onCancel: () => void; onResolve: (c: Partial<Record<UnitKey, Choice>>) => Promise<void> }) {
  const { t } = useTranslation();
  // Default to keeping your own work: nothing you typed disappears unless you choose so.
  const [choices, setChoices] = React.useState<Partial<Record<UnitKey, Choice>>>(() => Object.fromEntries(result.conflicts.map((c) => [c.key, 'mine'])));
  const labelFor = (key: UnitKey) => {
    const [kind, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'field') return t(`review.conflictField.${rest}`, { defaultValue: rest });
    if (kind === 'order') return t('review.conflict.order', { list: t(`review.${rest}`) });
    return t(`review.${kind}`);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      <DialogContent closeLabel={t('common.close')} className="max-w-2xl">
        <DialogTitle>{t('review.conflict.title')}</DialogTitle>
        <DialogDescription>{t('review.conflict.body')}</DialogDescription>
        <ul className="mt-4 flex max-h-[60vh] flex-col gap-4 overflow-y-auto">
          {result.conflicts.map((c) => (
            <li key={c.key}>
              <fieldset className="rounded-lg border-2 border-border p-3">
                <legend className="px-1 font-semibold">{labelFor(c.key)}</legend>
                {(['mine', 'theirs'] as const).map((side) => (
                  <label key={side} className="mt-2 flex cursor-pointer items-start gap-3 rounded-lg p-2 has-[:checked]:bg-accent has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-ring">
                    <input
                      type="radio"
                      name={`c-${c.key}`}
                      className="mt-1 size-5 accent-[var(--primary)]"
                      checked={choices[c.key] === side}
                      onChange={() => setChoices((ch) => ({ ...ch, [c.key]: side }))}
                    />
                    <span>
                      <span className="block font-semibold">{t(side === 'mine' ? 'review.conflict.mine' : 'review.conflict.theirs')}</span>
                      <span className="block break-words text-muted-foreground">{describe(c[side]) || t('review.conflict.deleted')}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button onClick={() => void onResolve(choices)}>{t('review.conflict.save')}</Button>
          <Button variant="ghost" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
