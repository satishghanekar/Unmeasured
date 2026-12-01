/**
 * Recipe detail (Phase 3). Always shows the *published* revision, including its allergen
 * state; a newer draft never changes what the family sees here until it is published
 * (Phase 3 DoD). Anyone in the household, learners included, can read it in any of the
 * five languages; translations are made once per revision and numbers are guarded.
 */
import { Languages, ShieldAlert, ShieldCheck } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useSession } from '../auth/session';
import { Page, PageHeader } from '../components/PageHeader';
import { Card } from '../components/ui/card';
import type { StoredTranslation } from '../data/types';
import { useRecipe } from '../hooks/useRecipe';
import { RecipeActions, SharePanel } from '../components/RecipeActions';
import { LANGUAGE_NAMES, UI_LANGS, type UiLang } from '../i18n';
import { cn } from '../lib/utils';
import type { RecipeDraft } from '../schemas/draft';

type View = 'original' | UiLang;

export function RecipePage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const location = useLocation();
  const { repo, can } = useSession();
  const { detail, fromCache, offlineSaved, saveOffline, removeOffline } = useRecipe(id);
  const [view, setView] = React.useState<View>('original');
  const [translation, setTranslation] = React.useState<StoredTranslation | null>(null);
  const [tState, setTState] = React.useState<'idle' | 'loading' | 'failed'>('idle');
  const justPublished = (location.state as { published?: boolean } | null)?.published;

  const choose = async (v: View) => {
    setView(v);
    setTranslation(null);
    setTState('idle');
    if (v === 'original' || !detail?.published) return;
    setTState('loading');
    try {
      const rev = detail.published.revision_number;
      const tr = (await repo.getTranslation(id, v, rev)) ?? (await repo.translateRecipe(id, v));
      setTranslation(tr);
      setTState('idle');
    } catch {
      setTState('failed');
    }
  };

  if (detail === undefined) {
    return (
      <Page>
        <p role="status" className="text-muted-foreground">
          {t('recipe.loading')}
        </p>
      </Page>
    );
  }
  if (!detail) {
    return (
      <Page>
        <PageHeader title={t('recipe.notFound')} />
        <Link to="/vault" className="mt-4 inline-block font-semibold">
          {t('recipe.back')}
        </Link>
      </Page>
    );
  }

  const snap = detail.published?.snapshot ?? null;
  const origLang = snap?.original_languages[0] ?? detail.original_languages[0];
  const canReview = can('recipe.editDraft') && !!detail.draft;
  const title = translation?.payload.title ?? snap?.title ?? detail.title;

  return (
    <Page>
      <PageHeader
        title={title}
        description={
          <>
            {detail.cook_name ? t('recipe.byCook', { cook: detail.cook_name }) : null}
            {detail.published ? ` · ${t('recipe.revision', { n: detail.published.revision_number })}` : null}
          </>
        }
      />
      {justPublished && (
        <p role="status" className="mt-3 rounded-lg bg-verified-tint p-3 font-semibold text-verified">
          {t('review.published')}
        </p>
      )}

      {detail.draft && (
        <Card className="mt-4 flex flex-wrap items-center gap-3 p-4">
          <p className="flex-1">{snap ? t('recipe.newerDraft') : t('recipe.draftWaiting')}</p>
          {canReview && (
            <Link to={`/recipes/${id}/review`} className="inline-flex min-h-12 items-center rounded-lg bg-primary px-5 font-semibold text-primary-foreground no-underline hover:bg-primary-strong">
              {t('recipe.review')}
            </Link>
          )}
        </Card>
      )}

      {!snap ? (
        <p className="mt-6">{detail.draft ? t('recipe.notPublished') : t('recipe.beingWritten')}</p>
      ) : (
        <>
          <RecipeActions
            recipeId={id}
            snap={snap}
            cook={detail.cook_name}
            offlineSaved={offlineSaved}
            fromCache={fromCache}
            onSaveOffline={saveOffline}
            onRemoveOffline={removeOffline}
          />
          {can('share.manage') && detail.share !== undefined && !fromCache && <SharePanel recipeId={id} initial={detail.share ?? null} />}
          <LanguagePicker view={view} cook={detail.cook_name} onChoose={(v) => void choose(v)} />
          {tState === 'loading' && (
            <p role="status" className="mt-3 text-muted-foreground">
              {t('recipe.translating')}
            </p>
          )}
          {tState === 'failed' && (
            <p role="alert" className="mt-3 font-semibold text-destructive">
              {t('recipe.translateFailed')}
            </p>
          )}
          {translation && (
            <p className="mt-3 text-sm text-muted-foreground">
              {t('recipe.machineTranslated')}
              {translation.payload.numeric_mismatches?.length ? ` ${t('recipe.numbersKept')}` : ''}
            </p>
          )}
          <AllergenPanel snap={snap} />
          <RecipeBody snap={snap} translation={view === 'original' ? null : translation} lang={view === 'original' || !translation ? origLang : view} />
        </>
      )}
    </Page>
  );
}

function LanguagePicker({ view, cook, onChoose }: { view: View; cook: string | null; onChoose: (v: View) => void }) {
  const { t } = useTranslation();
  const options: View[] = ['original', ...UI_LANGS];
  return (
    <fieldset className="mt-6">
      <legend className="mb-2 flex items-center gap-2 font-semibold">
        <Languages className="size-5" aria-hidden />
        {t('recipe.readIn')}
      </legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label
            key={o}
            lang={o === 'original' ? undefined : o}
            className={cn(
              'flex min-h-12 cursor-pointer items-center rounded-full border-2 px-4 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring',
              view === o ? 'border-primary bg-accent text-accent-foreground' : 'border-border bg-card',
            )}
          >
            <input type="radio" name="read-in" className="sr-only" checked={view === o} onChange={() => onChoose(o)} />
            {o === 'original' ? (cook ? t('recipe.original', { cook }) : t('recipe.originalNoCook')) : LANGUAGE_NAMES[o]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Allergen state from the published revision snapshot only (SPEC principle 5). */
function AllergenPanel({ snap }: { snap: RecipeDraft }) {
  const { t } = useTranslation();
  const ok = snap.allergen_review_status === 'confirmed';
  const list = snap.confirmed_allergens.map((a) => t(`allergen.${a}`, { defaultValue: a })).join(', ');
  return (
    <section aria-labelledby="allergen-panel-h" className={cn('mt-6 rounded-xl p-4', ok ? 'bg-verified-tint text-verified' : 'bg-pending-tint text-pending')}>
      <h2 id="allergen-panel-h" className="flex items-center gap-2 text-lg font-semibold">
        {ok ? <ShieldCheck className="size-5" aria-hidden /> : <ShieldAlert className="size-5" aria-hidden />}
        {t('recipe.allergens.title')}
      </h2>
      <p className="mt-1 font-semibold" data-testid="published-allergens">
        {!ok ? t('recipe.allergens.notChecked') : list ? t('recipe.allergens.contains', { list }) : t('recipe.allergens.none')}
      </p>
      {ok && <p className="text-sm">{t('recipe.allergens.checkedBy')}</p>}
    </section>
  );
}

function RecipeBody({ snap, translation, lang }: { snap: RecipeDraft; translation: StoredTranslation | null; lang?: string }) {
  const { t } = useTranslation();
  const tr = translation?.payload;
  const ingT = new Map(tr?.ingredients.map((i) => [i.id, i]));
  const stepT = new Map(tr?.steps.map((s) => [s.id, s]));
  const story = tr ? tr.story_summary : snap.story_summary;
  const equipment = tr ? tr.equipment : snap.equipment;
  return (
    <div lang={lang} className="mt-6 flex flex-col gap-8">
      {story && (
        <section aria-labelledby="story-h">
          <h2 id="story-h" className="text-xl font-semibold">
            {t('recipe.story')}
          </h2>
          <p className="mt-2 text-lg italic">{story}</p>
        </section>
      )}
      <section aria-labelledby="ing-view-h">
        <h2 id="ing-view-h" className="text-2xl font-semibold">
          {t('recipe.ingredients')}
        </h2>
        {snap.servings_display && <p className="text-muted-foreground">{t('recipe.servings', { servings: snap.servings_display })}</p>}
        <ul className="mt-3 flex flex-col divide-y divide-border rounded-xl bg-card shadow-sm">
          {snap.ingredients.map((i) => {
            const x = ingT.get(i.id);
            return (
              <li key={i.id} className="flex flex-wrap justify-between gap-2 p-3">
                <span className="font-semibold">{x?.name_translated ?? i.name_display}</span>
                <span>{x ? x.quantity_original_display : i.quantity_original}</span>
              </li>
            );
          })}
        </ul>
        {equipment.length > 0 && (
          <p className="mt-3">
            <span className="font-semibold">{t('recipe.equipment')}: </span>
            {equipment.join(', ')}
          </p>
        )}
      </section>
      <section aria-labelledby="steps-view-h">
        <h2 id="steps-view-h" className="text-2xl font-semibold">
          {t('recipe.steps')}
        </h2>
        <ol className="mt-3 flex flex-col gap-4">
          {snap.steps.map((s) => {
            const x = stepT.get(s.id);
            const cueT = new Map(x?.sensory_cues_translated.map((c) => [c.id, c.text]));
            return (
              <li key={s.id} className="flex gap-4">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-accent-foreground" aria-hidden>
                  {s.step_number}
                </span>
                <div className="flex flex-col gap-2">
                  <p className="text-lg">{x?.instruction_translated ?? s.instruction_display}</p>
                  {s.sensory_cues.map((c) => (
                    <p key={c.id} className="rounded-lg bg-sunken px-3 py-2">
                      <span className="font-semibold">{t(`recipe.cue.${c.type}`)}: </span>
                      {cueT.get(c.id) ?? c.text}
                    </p>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
