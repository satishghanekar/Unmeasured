/**
 * Public share view (/share/:token, Phase 4). No sign-in. Shows only what the family
 * chose to include; audio only if include_audio was turned on. A revoked or unknown
 * link shows the same "no longer works" message (the server returns nothing for both).
 */
import { ShieldCheck, Volume2 } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { useSession } from '../auth/session';
import { Wordmark } from '../components/Logo';
import { Button } from '../components/ui/button';
import type { PublicShare } from '../data/types';

export function SharedRecipePage() {
  const { t } = useTranslation();
  const { token = '' } = useParams();
  const { repo } = useSession();
  const [share, setShare] = React.useState<PublicShare | null | undefined>(undefined);

  React.useEffect(() => {
    let alive = true;
    repo
      .readPublicShare(token)
      .then((s) => alive && setShare(s))
      .catch(() => alive && setShare(null));
    // Shared pages shouldn't end up in search results.
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => {
      alive = false;
      meta.remove();
    };
  }, [repo, token]);

  React.useEffect(() => {
    document.title = `${share?.title ?? t('share.title')} · Unmeasured`;
  }, [share, t]);

  const lang = share?.original_languages[0];
  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b border-border bg-card px-4 py-3">
        <Wordmark />
      </header>
      <main className="mx-auto w-full max-w-3xl px-4 py-8 md:px-8">
        {share === undefined ? (
          <p role="status" className="text-muted-foreground">
            {t('common.loading')}
          </p>
        ) : share === null ? (
          <>
            <h1 className="text-3xl font-semibold">{t('share.goneTitle')}</h1>
            <p className="mt-3 text-lg">{t('share.goneBody')}</p>
          </>
        ) : (
          <article className="flex flex-col gap-8">
            <div>
              <h1 className="text-4xl font-semibold" lang={lang}>
                {share.title}
              </h1>
              {share.cook_name && <p className="mt-1 text-lg text-muted-foreground">{t('recipe.byCook', { cook: share.cook_name })}</p>}
              <p className="mt-2 text-sm text-muted-foreground">{t('share.sharedBy')}</p>
            </div>
            {share.story_summary && (
              <p className="text-lg italic" lang={lang}>
                {share.story_summary}
              </p>
            )}
            {share.allergen_review_status === 'confirmed' && (
              <p className="flex items-center gap-2 rounded-xl bg-verified-tint p-4 font-semibold text-verified">
                <ShieldCheck className="size-5 shrink-0" aria-hidden />
                {share.confirmed_allergens?.length
                  ? t('recipe.allergens.contains', { list: share.confirmed_allergens.map((a) => t(`allergen.${a}`, { defaultValue: a })).join(', ') })
                  : t('recipe.allergens.none')}
              </p>
            )}
            <section aria-labelledby="sh-ing">
              <h2 id="sh-ing" className="text-2xl font-semibold">
                {t('recipe.ingredients')}
              </h2>
              <ul className="mt-3 flex flex-col divide-y divide-border rounded-xl bg-card shadow-sm" lang={lang}>
                {share.ingredients.map((i) => (
                  <li key={i.id} className="flex flex-wrap justify-between gap-2 p-3">
                    <span className="font-semibold">{i.name_display}</span>
                    <span>{i.quantity_original}</span>
                  </li>
                ))}
              </ul>
            </section>
            <section aria-labelledby="sh-steps">
              <h2 id="sh-steps" className="text-2xl font-semibold">
                {t('recipe.steps')}
              </h2>
              <ol className="mt-3 flex flex-col gap-4">
                {share.steps.map((s) => (
                  <li key={s.id} className="flex gap-4">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-accent-foreground" aria-hidden>
                      {s.step_number}
                    </span>
                    <div className="flex flex-col gap-2" lang={lang}>
                      <p className="text-lg">{s.instruction_display}</p>
                      {s.sensory_cues.map((c) => (
                        <p key={c.id} className="rounded-lg bg-sunken px-3 py-2">
                          <span className="font-semibold" lang={undefined}>
                            {t(`recipe.cue.${c.type}`)}:{' '}
                          </span>
                          {c.text}
                        </p>
                      ))}
                      {s.audio_media_id && share.audio_media_ids?.includes(s.audio_media_id) && <SharedAudio token={token} mediaId={s.audio_media_id} n={s.step_number} />}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </article>
        )}
      </main>
    </div>
  );
}

function SharedAudio({ token, mediaId, n }: { token: string; mediaId: string; n: number }) {
  const { t } = useTranslation();
  const { repo } = useSession();
  const [url, setUrl] = React.useState<string | null>(null);
  React.useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  if (url) return <audio src={url} controls className="w-full" aria-label={t('cook.stepAudio', { n })} />;
  return (
    <Button
      size="sm"
      variant="outline"
      className="self-start"
      onClick={async () => {
        try {
          setUrl(URL.createObjectURL(await repo.fetchSharedMedia(token, mediaId)));
        } catch {
          /* link may have been revoked meanwhile */
        }
      }}
    >
      <Volume2 aria-hidden />
      {t('cook.hearStep')}
    </Button>
  );
}
