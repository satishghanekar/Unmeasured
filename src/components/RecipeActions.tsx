/**
 * Recipe page actions (Phase 4): Start cooking, Save for offline, Copy for WhatsApp
 * (everyone, learners included), and the share-link panel (owners and contributors).
 */
import { Check, ChefHat, Copy, HardDriveDownload, Link2, MessageCircle, Trash2 } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useSession } from '../auth/session';
import type { ShareSettings, ShareState } from '../data/types';
import type { PrefetchResult } from '../db/sync';
import { whatsAppText, whatsAppUrl } from '../lib/whatsapp';
import type { RecipeDraft } from '../schemas/draft';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Input } from './ui/input';

export function RecipeActions({
  recipeId,
  snap,
  cook,
  offlineSaved,
  fromCache,
  onSaveOffline,
  onRemoveOffline,
}: {
  recipeId: string;
  snap: RecipeDraft;
  cook: string | null;
  offlineSaved: boolean;
  fromCache: boolean;
  onSaveOffline: () => Promise<PrefetchResult | null>;
  onRemoveOffline: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const text = () =>
    whatsAppText(snap, cook, {
      from: (c) => t('recipe.byCook', { cook: c }),
      ingredients: t('recipe.ingredients'),
      method: t('recipe.steps'),
      cue: (type) => t(`recipe.cue.${type}`),
      allergens:
        snap.allergen_review_status === 'confirmed'
          ? snap.confirmed_allergens.length
            ? t('recipe.allergens.contains', { list: snap.confirmed_allergens.map((a) => t(`allergen.${a}`, { defaultValue: a })).join(', ') })
            : t('recipe.allergens.none')
          : null,
      footer: t('share.footer'),
    });

  return (
    <div className="mt-6 flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <Link
          to={`/recipes/${recipeId}/cook`}
          className="inline-flex min-h-14 items-center gap-2 rounded-lg bg-primary px-6 text-lg font-semibold text-primary-foreground no-underline hover:bg-primary-strong"
        >
          <ChefHat className="size-5" aria-hidden />
          {t('cook.start')}
        </Link>
        {offlineSaved ? (
          <Button
            variant="outline"
            size="lg"
            disabled={busy || fromCache}
            onClick={async () => {
              setBusy(true);
              await onRemoveOffline();
              setStatus(t('offline.removed'));
              setBusy(false);
            }}
          >
            <Trash2 aria-hidden />
            {t('offline.remove')}
          </Button>
        ) : (
          <Button
            variant="outline"
            size="lg"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setStatus(t('offline.saving'));
              const r = await onSaveOffline();
              setStatus(r && r.failed.length === 0 ? t('offline.saved') : t('offline.failed'));
              setBusy(false);
            }}
          >
            <HardDriveDownload aria-hidden />
            {t('offline.save')}
          </Button>
        )}
        <Button
          variant="outline"
          size="lg"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text());
              setStatus(t('share.copied'));
            } catch {
              setStatus(t('share.copyFailed'));
            }
          }}
        >
          <Copy aria-hidden />
          {t('share.copyText')}
        </Button>
        <a
          href={whatsAppUrl(text())}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-14 items-center gap-2 rounded-lg border-2 border-input bg-card px-6 text-lg font-semibold text-foreground no-underline hover:bg-sunken"
        >
          <MessageCircle className="size-5" aria-hidden />
          {t('share.whatsapp')}
        </a>
      </div>
      {offlineSaved && (
        <p className="flex items-center gap-2 text-sm text-verified">
          <Check className="size-4" aria-hidden />
          {t('offline.ready')}
        </p>
      )}
      <p role="status" className="text-sm text-muted-foreground" data-testid="recipe-status">
        {status}
      </p>
    </div>
  );
}

export function SharePanel({ recipeId, initial }: { recipeId: string; initial: ShareState | null }) {
  const { t } = useTranslation();
  const { repo } = useSession();
  const [state, setState] = React.useState<ShareState>(
    initial ?? { share_token: null, share_settings_json: { include_story: false, include_allergens: true, include_audio: false } },
  );
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState('');
  const url = state.share_token ? `${window.location.origin}/share/${state.share_token}` : null;

  const run = async (action: 'create' | 'revoke' | 'update_settings', settings?: Partial<ShareSettings>, done?: string) => {
    setBusy(true);
    try {
      setState(await repo.manageShareLink(recipeId, action, settings));
      if (done) setMsg(done);
    } catch {
      setMsg(t('common.error'));
    }
    setBusy(false);
  };

  const toggles: (keyof ShareSettings)[] = ['include_allergens', 'include_story', 'include_audio'];
  return (
    <Card className="mt-6 flex flex-col gap-4 p-5">
      <h2 className="flex items-center gap-2 text-xl font-semibold">
        <Link2 className="size-5" aria-hidden />
        {t('share.linkTitle')}
      </h2>
      <p className="text-muted-foreground">{t('share.linkHelp')}</p>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-semibold">{t('share.include')}</legend>
        {toggles.map((k) => (
          <label key={k} className="flex min-h-12 cursor-pointer items-center gap-3 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-ring">
            <input
              type="checkbox"
              className="size-5 accent-[var(--primary)]"
              checked={state.share_settings_json[k]}
              disabled={busy}
              onChange={(e) => void run('update_settings', { [k]: e.target.checked })}
            />
            {t(`share.${k}`)}
          </label>
        ))}
      </fieldset>
      {url ? (
        <div className="flex flex-col gap-3">
          <label htmlFor="share-url" className="font-semibold">
            {t('share.linkLabel')}
          </label>
          <Input id="share-url" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          <div className="flex flex-wrap gap-3">
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(url);
                  setMsg(t('share.copied'));
                } catch {
                  setMsg(t('share.copyFailed'));
                }
              }}
            >
              <Copy aria-hidden />
              {t('invite.copy')}
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void run('revoke', undefined, t('share.revoked'))}>
              {t('share.revoke')}
            </Button>
          </div>
        </div>
      ) : (
        <Button className="self-start" disabled={busy} onClick={() => void run('create', undefined, t('share.created'))}>
          <Link2 aria-hidden />
          {t('share.create')}
        </Button>
      )}
      <p role="status" className="text-sm" data-testid="share-status">
        {msg}
      </p>
    </Card>
  );
}
