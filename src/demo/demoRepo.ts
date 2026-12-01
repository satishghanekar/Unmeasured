/**
 * Demo household used when Supabase isn't configured (see .env.example). Lets the UI
 * be reviewed on a phone or iPad before any accounts exist. Nothing leaves the device.
 */
import type { Role } from '../auth/permissions';
import type { VaultRepo } from '../data/repo';
import type { AiJob, Member, RecipeSummary, VaultSummary } from '../data/types';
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
    allergen_review_status: 'pending',
    current_revision: 0,
    updated_at: daysAgo(0.2),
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
    allergen_review_status: null,
    current_revision: 0,
    updated_at: daysAgo(0.01),
  },
];

const MEMBERS: Member[] = [
  { user_id: DEMO_USER_ID, role: 'owner', display_name: 'You', email: 'you@example.com' },
  { user_id: 'demo-aai', role: 'contributor', display_name: 'Aai', email: null },
  { user_id: 'demo-riya', role: 'learner', display_name: 'Riya', email: null },
];

const JOBS: AiJob[] = [{ id: 'j1', recipe_id: 'r-modak', recipe_title: 'उकडीचे मोदक', status: 'processing', updated_at: daysAgo(0.01) }];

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
        if (recipe) recipe.allergen_review_status = 'pending';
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
  };
}
