/**
 * Demo household used when Supabase isn't configured (see .env.example). Lets the UI
 * be reviewed on a phone or iPad before any accounts exist. Nothing leaves the device.
 */
import type { Role } from '../auth/permissions';
import type { VaultRepo } from '../data/repo';
import type { AiJob, Member, PublicShare, RecipeSummary, ShareState, StoredTranslation, VaultSummary } from '../data/types';
import { lookupTerm, termIn } from '../i18n/glossary';
import { fieldHash } from '../lib/pgJson';
import type { RecipeDraft } from '../schemas/draft';
import { sampleDraft, samplePoheRevision } from './sampleDraft';
import type { UiLang } from '../i18n';

export const DEMO_USER_ID = 'demo-user';
export const DEMO_VAULT_ID = 'demo-vault';
const DEMO_ROLE_KEY = 'unmeasured:demo_role';

export function getDemoRole(): Role {
  try {
    const v = globalThis.sessionStorage?.getItem(DEMO_ROLE_KEY);
    if (v === 'owner' || v === 'contributor' || v === 'learner') return v;
  } catch {
    /* ignore */
  }
  return 'owner';
}

export function setDemoRole(role: Role) {
  try {
    globalThis.sessionStorage?.setItem(DEMO_ROLE_KEY, role);
  } catch {
    /* ignore */
  }
}

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

type DemoRecipe = RecipeSummary & { translations: Partial<Record<UiLang, string>> };

const RECIPES: DemoRecipe[] = [
  {
    id: 'r-kande-pohe',
    title: 'कांदे पोहे',
    title_lang: 'mr',
    translations: { en: 'Kande pohe', hi: 'कांदा पोहा', te: 'ఉల్లి అటుకులు', gu: 'કાંદા પૌંઆ' },
    cook_name: 'Aaji',
    original_languages: ['mr'],
    lifecycle_status: 'published',
    dietary_tags: ['vegetarian', 'poha', 'breakfast'],
    allergen_review_status: 'confirmed',
    current_revision: 2,
    updated_at: daysAgo(1),
  },
  {
    id: 'r-kadhi',
    title: 'ગુજરાતી કઢી',
    title_lang: 'gu',
    translations: { en: 'Gujarati kadhi', mr: 'गुजराती कढी', hi: 'गुजराती कढ़ी', te: 'గుజరాతీ కఢీ' },
    cook_name: 'Ba',
    original_languages: ['gu'],
    lifecycle_status: 'published',
    dietary_tags: ['vegetarian', 'curd', 'kadhi'],
    allergen_review_status: 'confirmed',
    current_revision: 1,
    updated_at: daysAgo(4),
  },
  {
    id: 'r-aloo-methi',
    title: 'आलू मेथी',
    title_lang: 'hi',
    translations: { en: 'Potatoes with fenugreek', mr: 'बटाटा मेथी', te: 'ఆలూ మేతి', gu: 'બટાકા મેથી' },
    cook_name: 'Nani',
    original_languages: ['hi'],
    lifecycle_status: 'published',
    dietary_tags: ['vegetarian', 'methi'],
    allergen_review_status: 'confirmed',
    current_revision: 1,
    updated_at: daysAgo(9),
  },
  {
    id: 'r-pesarattu',
    title: 'పెసరట్టు',
    title_lang: 'te',
    translations: { en: 'Pesarattu (green gram dosa)', mr: 'पेसरट्टू', hi: 'पेसरट्टू', gu: 'પેસરટ્ટુ' },
    cook_name: 'Ammamma',
    original_languages: ['te', 'en'],
    lifecycle_status: 'draft',
    dietary_tags: ['vegetarian'],
    allergen_review_status: null,
    current_revision: 0,
    updated_at: daysAgo(0.01),
  },
  {
    id: 'r-modak',
    title: 'उकडीचे मोदक',
    title_lang: 'mr',
    translations: { en: 'Steamed modak' },
    cook_name: 'Aaji',
    original_languages: ['mr'],
    lifecycle_status: 'draft',
    dietary_tags: [],
    allergen_review_status: 'pending',
    current_revision: 0,
    updated_at: daysAgo(0.2),
  },
];

const MEMBERS: Member[] = [
  { user_id: DEMO_USER_ID, role: 'owner', display_name: 'You', email: 'you@example.com' },
  { user_id: 'demo-aai', role: 'contributor', display_name: 'Aai', email: null },
  { user_id: 'demo-riya', role: 'learner', display_name: 'Riya', email: null },
];

const JOBS: AiJob[] = [{ id: 'j1', recipe_id: 'r-pesarattu', recipe_title: 'పెసరట్టు', status: 'processing', updated_at: daysAgo(0.01) }];

// Full recipe bodies for the Review and Recipe pages (Phase 3).
interface DemoDetail {
  share?: ShareState;
  draft_version: number;
  draft: RecipeDraft | null;
  revisions: Map<number, RecipeDraft>;
  translations: Map<string, StoredTranslation>;
}
const seedDetails = () =>
  new Map<string, DemoDetail>([
    ['r-modak', { draft_version: 3, draft: sampleDraft('उकडीचे मोदक'), revisions: new Map(), translations: new Map() }],
    ['r-kande-pohe', { draft_version: 9, draft: null, revisions: new Map([[2, samplePoheRevision()]]), translations: new Map() }],
  ]);
let DETAILS = seedDetails();
const PRISTINE_RECIPES = structuredClone(RECIPES);
const PRISTINE_JOBS = structuredClone(JOBS);

/** Tests: put the demo household back the way it started. */
export function resetDemoData() {
  RECIPES.splice(0, RECIPES.length, ...structuredClone(PRISTINE_RECIPES));
  JOBS.splice(0, JOBS.length, ...structuredClone(PRISTINE_JOBS));
  DETAILS = seedDetails();
}
function detailFor(id: string): DemoDetail {
  let d = DETAILS.get(id);
  if (!d) {
    d = { draft_version: 1, draft: null, revisions: new Map(), translations: new Map() };
    DETAILS.set(id, d);
  }
  return d;
}

/** Demo stand-in for the Worker's translate: titles from the seed data; numbers untouched by construction. */
function demoTranslate(snapshot: RecipeDraft, lang: UiLang, title: string | undefined, revision: number): StoredTranslation {
  return {
    target_lang: lang,
    source_revision_number: revision,
    payload: {
      title: title ?? snapshot.title,
      story_summary: snapshot.story_summary,
      prep_ahead: snapshot.prep_ahead,
      equipment: snapshot.equipment,
      ingredients: snapshot.ingredients.map((i) => ({
        id: i.id,
        name_translated: (() => { const e = lookupTerm(i.name_display); return e ? termIn(e, lang) : i.name_display; })(),
        quantity_original_display: i.quantity_original,
        notes_translated: i.notes,
      })),
      steps: snapshot.steps.map((st) => ({
        id: st.id,
        instruction_translated: st.instruction_display,
        sensory_cues_translated: st.sensory_cues.map((c) => ({ id: c.id, text: c.text })),
      })),
    },
  };
}

const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));

// Module-level so captures made in demo mode show up in the Vault (and "write up").
const jobListeners = new Set<() => void>();
const emit = () => jobListeners.forEach((fn) => fn());

/** Demo stand-in for the network side of the outbox. */
export function createDemoSyncApi(opts: { stepMs?: number } = {}): import('../db/outbox').SyncApi {
  const stepMs = opts.stepMs ?? 2500;
  return {
    async createRecipe(p) {
      if (RECIPES.some((r) => r.id === p.id)) return;
      RECIPES.unshift({
        id: p.id,
        title: p.title || 'Untitled recipe',
        title_lang: p.original_languages[0] ?? 'en',
        translations: {},
        cook_name: p.cook_name,
        original_languages: p.original_languages,
        lifecycle_status: 'draft',
        dietary_tags: [],
        allergen_review_status: null,
        current_revision: 0,
        updated_at: new Date().toISOString(),
      });
      emit();
    },
    async recordConsent() {},
    async uploadMedia() {
      await wait(300);
    },
    async requestExtraction(p) {
      if (JOBS.some((j) => j.id === p.job_id)) return;
      const recipe = RECIPES.find((r) => r.id === p.recipe_id);
      const job: AiJob = { id: p.job_id, recipe_id: p.recipe_id, recipe_title: recipe?.title ?? null, status: 'queued', updated_at: new Date().toISOString() };
      JOBS.unshift(job);
      emit();
      setTimeout(() => {
        job.status = 'processing';
        emit();
      }, stepMs);
      setTimeout(() => {
        job.status = 'succeeded';
        if (recipe) {
          recipe.allergen_review_status = 'pending';
          const d = detailFor(recipe.id);
          d.draft = sampleDraft(recipe.title);
          d.draft_version++;
        }
        emit();
        setTimeout(() => {
          JOBS.splice(JOBS.indexOf(job), 1);
          emit();
        }, stepMs);
      }, stepMs * 3);
    },
  };
}

export function createDemoRepo(): VaultRepo {
  const members = MEMBERS.map((m) => ({ ...m }));
  let invites = 0;
  return {
    async listVaults(): Promise<VaultSummary[]> {
      return [{ id: DEMO_VAULT_ID, name: "Aaji's Kitchen", role: getDemoRole(), max_seats: 6, ui_language: 'mr' }];
    },
    async createVault() {
      return DEMO_VAULT_ID;
    },
    async listRecipes(_vaultId, lang) {
      await wait();
      return RECIPES.map(({ translations, ...r }) => ({ ...r, title_translated: lang === r.title_lang ? null : (translations[lang] ?? null) }));
    },
    async listMembers() {
      return members.map((m) => (m.user_id === DEMO_USER_ID ? { ...m, role: getDemoRole() } : m));
    },
    async seatsUsed() {
      return members.length + invites;
    },
    async listActiveJobs() {
      return JOBS.map((j) => ({ ...j }));
    },
    subscribeJobs(_vaultId, onChange) {
      jobListeners.add(onChange);
      return () => jobListeners.delete(onChange);
    },
    async setMemberRole(_v, userId, role) {
      const m = members.find((x) => x.user_id === userId);
      if (m) m.role = role;
    },
    async createInvite() {
      await wait(400);
      invites++;
      const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      return { url: `${location.origin}/invite/${token}`, expires_at: new Date(Date.now() + 72 * 3600_000).toISOString() };
    },
    async acceptInvite() {
      await wait(400);
      return { vault_id: DEMO_VAULT_ID, role: 'learner' };
    },

    async getRecipe(id) {
      await wait(60);
      const r = RECIPES.find((x) => x.id === id);
      if (!r) return null;
      const d = detailFor(id);
      const snap = d.revisions.get(r.current_revision);
      return {
        id: r.id,
        vault_id: DEMO_VAULT_ID,
        title: r.title,
        cook_name: r.cook_name,
        original_languages: r.original_languages,
        lifecycle_status: r.lifecycle_status,
        current_revision: r.current_revision,
        draft_version: d.draft_version,
        draft: d.draft ? structuredClone(d.draft) : null,
        published: snap ? { revision_number: r.current_revision, snapshot: structuredClone(snap), original_romanized: null } : null,
        media: [],
        share: getDemoRole() === 'learner' ? null : (d.share ?? { share_token: null, share_settings_json: { include_story: false, include_allergens: true, include_audio: false } }),
      };
    },
    async saveDraft(id, expected, draft) {
      await wait(80);
      const d = detailFor(id);
      if (d.draft_version !== expected) return { ok: false, draft_version: d.draft_version, draft: structuredClone(d.draft!) };
      d.draft = structuredClone(draft);
      d.draft_version++;
      return { ok: true, draft_version: d.draft_version };
    },
    async patchDraftField(id, path, expectedHash, value) {
      await wait(80);
      const d = detailFor(id);
      if (!d.draft) throw new Error('No draft');
      const parts = path.split('.');
      const current = parts.reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), d.draft);
      if (fieldHash(current) !== expectedHash) return { ok: false, draft_version: d.draft_version, current_value: current };
      let o = d.draft as unknown as Record<string, unknown>;
      for (const k of parts.slice(0, -1)) o = o[k] as Record<string, unknown>;
      o[parts.at(-1)!] = structuredClone(value);
      d.draft_version++;
      return { ok: true, draft_version: d.draft_version };
    },
    async publishRecipe(id, expected) {
      await wait(120);
      const d = detailFor(id);
      const r = RECIPES.find((x) => x.id === id)!;
      if (d.draft_version !== expected) return { ok: false, draft_version: d.draft_version, draft: structuredClone(d.draft!) };
      if (!d.draft || d.draft.allergen_review_status !== 'confirmed') throw new Error('VALIDATION_FAILED: allergen review is not complete');
      const rev = r.current_revision + 1;
      d.revisions.set(rev, structuredClone(d.draft));
      r.title = d.draft.title || r.title;
      r.current_revision = rev;
      r.lifecycle_status = 'published';
      r.allergen_review_status = 'confirmed';
      r.dietary_tags = d.draft.dietary_tags;
      r.updated_at = new Date().toISOString();
      d.draft = null;
      d.draft_version++;
      emit();
      return { ok: true, revision_number: rev, draft_version: d.draft_version };
    },
    async getTranslation(id, lang, revision) {
      return detailFor(id).translations.get(`${lang}:${revision}`) ?? null;
    },
    async translateRecipe(id, lang) {
      await wait(500);
      const r = RECIPES.find((x) => x.id === id)!;
      const d = detailFor(id);
      const snap = d.revisions.get(r.current_revision);
      if (!snap) throw new Error('Nothing published to translate');
      const t = demoTranslate(snap, lang, r.translations[lang], r.current_revision);
      d.translations.set(`${lang}:${r.current_revision}`, t);
      return t;
    },
    async romanizeRevision() {},
    async fetchMedia() {
      throw new Error('No media in demo mode');
    },

    async manageShareLink(id, action, settings) {
      await wait(80);
      if (getDemoRole() === 'learner') throw new Error('UNAUTHORIZED: learners cannot share');
      const r = RECIPES.find((x) => x.id === id)!;
      const d = detailFor(id);
      const cur = d.share ?? { share_token: null, share_settings_json: { include_story: false, include_allergens: true, include_audio: false } };
      const share_settings_json = { ...cur.share_settings_json, ...settings };
      if (action === 'create' && r.current_revision < 1) throw new Error('VALIDATION_FAILED: publish the recipe before sharing it');
      const share_token = action === 'create' ? crypto.randomUUID() : action === 'revoke' ? null : cur.share_token;
      d.share = { share_token, share_settings_json };
      return structuredClone(d.share);
    },
    async readPublicShare(token) {
      await wait(60);
      for (const [id, d] of DETAILS) {
        if (!d.share?.share_token || d.share.share_token !== token) continue;
        const r = RECIPES.find((x) => x.id === id);
        const snap = r && d.revisions.get(r.current_revision);
        if (!r || !snap || r.lifecycle_status !== 'published') return null;
        const st = d.share.share_settings_json;
        const out: PublicShare = {
          title: snap.title,
          cook_name: r.cook_name,
          original_languages: r.original_languages,
          servings_display: snap.servings_display,
          equipment: snap.equipment,
          ingredients: snap.ingredients,
          steps: snap.steps.map(({ audio_media_id, audio_start_sec, audio_end_sec, ...rest }) => (st.include_audio ? { ...rest, audio_media_id, audio_start_sec, audio_end_sec } : rest)),
          revision_number: r.current_revision,
        };
        if (st.include_story) out.story_summary = snap.story_summary;
        if (st.include_allergens) Object.assign(out, { allergen_review_status: snap.allergen_review_status, confirmed_allergens: snap.confirmed_allergens });
        return out;
      }
      return null;
    },
    async fetchSharedMedia() {
      throw new Error('No media in demo mode');
    },
    async transferOwnership(_vaultId, newOwnerId) {
      await wait(120);
      const target = members.find((m) => m.user_id === newOwnerId);
      if (!target) throw new Error('VALIDATION_FAILED: new owner must already be a member');
      target.role = 'owner';
    },
    async requestAccountDeletion(confirm) {
      await wait(120);
      const shared = getDemoRole() === 'owner' && members.filter((m) => m.user_id !== DEMO_USER_ID && m.role !== 'owner').length > 0
        && !members.some((m) => m.user_id !== DEMO_USER_ID && m.role === 'owner');
      if (shared && !confirm) return { ok: false, code: 'OWNERSHIP_TRANSFER_REQUIRED', vaults: [{ vault_id: DEMO_VAULT_ID, name: "Aaji's Kitchen", members: members.length }] };
      return { ok: true, vault_deletion_scheduled_for: new Date(Date.now() + 14 * 86_400_000).toISOString() };
    },
  };
}
