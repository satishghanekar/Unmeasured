// @vitest-environment jsdom
/**
 * Phase 4 done criteria, exercised through the real UI:
 *  - a recipe saved for offline still opens in Cook Mode, with its audio, when the network is gone;
 *  - timers only for verified durations; trim and speed are remembered per device;
 *  - a revoked share link shows "no longer works";
 *  - an owner of a shared vault can't delete their account without transferring or typing the vault name;
 *  - Download everything produces a ZIP with the documented JSON.
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/App';
import type { VaultRepo } from '../../src/data/repo';
import type { RecipeDetail } from '../../src/data/types';
import { getDb } from '../../src/db/cache';
import { DEMO_VAULT_ID, createDemoRepo, resetDemoData, setDemoRole } from '../../src/demo/demoRepo';
import i18n, { initI18n } from '../../src/i18n';
import { AUDIO_SPEED_KEY, ingredientsInStep } from '../../src/pages/CookPage';
import { EXPORT_FORMAT, exportVault } from '../../src/services/exportVault';
import { seriousViolations } from './axe';

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  resetDemoData();
  await getDb().open();
  await Promise.all(getDb().tables.map((t) => t.clear()));
  await i18n.changeLanguage('en');
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:fake'), revokeObjectURL: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function open(path: string, role: 'owner' | 'contributor' | 'learner' = 'owner', repo?: VaultRepo) {
  setDemoRole(role);
  window.history.pushState({}, '', path);
  render(<App repoOverride={repo} />);
  await screen.findByRole('heading', { level: 1 });
}

/** Demo repo whose Pohe has a voice clip on step 1, an unverified timer on step 3, and a switchable network. */
function networkRepo() {
  const base = createDemoRepo();
  const net = { online: true, fetches: 0 };
  const repo: VaultRepo = {
    ...base,
    async getRecipe(id) {
      if (!net.online) throw new Error('Failed to fetch');
      const d = (await base.getRecipe(id)) as RecipeDetail | null;
      if (!d?.published) return d;
      const snap = structuredClone(d.published.snapshot);
      Object.assign(snap.steps[0]!, { audio_media_id: 'm-voice', audio_start_sec: 4, audio_end_sec: 30 });
      snap.steps[2]!.provenance.duration = { source: 'inferred', resolution: 'pending' };
      return { ...d, published: { ...d.published, snapshot: snap } };
    },
    async fetchMedia(id) {
      if (!net.online) throw new Error('Failed to fetch');
      net.fetches++;
      if (id !== 'm-voice') throw new Error('unknown media');
      return new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: 'audio/webm' });
    },
  };
  return { repo, net };
}

describe('Cook Mode', () => {
  it('works in airplane mode once saved for offline, voice clip included', async () => {
    const user = userEvent.setup();
    const { repo, net } = networkRepo();
    await open('/recipes/r-kande-pohe', 'learner', repo);
    await user.click(screen.getByRole('button', { name: 'Save for offline' }));
    await waitFor(() => expect(screen.getByTestId('recipe-status').textContent).toBe('Saved. This recipe now works without internet.'));
    expect(screen.getByText('On this device: works without internet')).toBeTruthy();
    expect(net.fetches).toBe(1);
    cleanup();

    // Airplane mode: every network call now fails.
    net.online = false;
    await open('/recipes/r-kande-pohe/cook', 'learner', repo);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('कांदे पोहे');
    expect(screen.getByText(/Step 1 of 3 · from this device/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Hear this step' }));
    expect(await screen.findByLabelText('The cook explaining step 1')).toBeTruthy();
    expect(screen.queryByText(/This recording isn't on this device/)).toBeNull();
    expect(await seriousViolations()).toEqual([]);
  });

  it('without a saved copy, offline Cook Mode says so instead of failing', async () => {
    const { repo, net } = networkRepo();
    net.online = false;
    await open('/recipes/r-kande-pohe/cook', 'learner', repo);
    expect(screen.getByText("This recipe isn't on this device and you're offline.")).toBeTruthy();
  });

  it('shows timers only for verified durations, and announces only the end', async () => {
    const user = userEvent.setup();
    const { repo } = networkRepo();
    await open('/recipes/r-kande-pohe/cook', 'contributor', repo);
    expect(screen.getByRole('timer', { name: 'Step timer' }).textContent).toBe('5:00');
    expect(screen.getByRole('alert').textContent).toBe('');
    await user.click(screen.getByRole('button', { name: 'Next step' }));
    expect(screen.getByRole('timer').textContent).toBe('4:00');
    await user.click(screen.getByRole('button', { name: 'Next step' }));
    expect(screen.getByText('Step 3 of 3')).toBeTruthy();
    // Step 3's 2 minutes is an unchecked AI guess: no timer.
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByRole('button', { name: 'Finished' })).toBeTruthy();
  });

  it('keeps the personal speed and per-step trim on this device', async () => {
    const user = userEvent.setup();
    const { repo } = networkRepo();
    await open('/recipes/r-kande-pohe/cook', 'learner', repo);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Speed' }), '1.25');
    expect(localStorage.getItem(AUDIO_SPEED_KEY)).toBe('1.25');
    await user.click(screen.getByText('Adjust where this clip starts and ends'));
    await user.click(screen.getByRole('button', { name: 'Start 2 seconds earlier' }));
    await user.click(screen.getByRole('button', { name: 'End 2 seconds later' }));
    await user.click(screen.getByRole('button', { name: 'End 2 seconds later' }));
    expect(screen.getByTestId('trim-start').textContent).toBe('-2s');
    expect(screen.getByTestId('trim-end').textContent).toBe('+4s');
    cleanup();

    await open('/recipes/r-kande-pohe/cook', 'learner', repo);
    expect((screen.getByRole('combobox', { name: 'Speed' }) as HTMLSelectElement).value).toBe('1.25');
    expect(screen.getByTestId('trim-end').textContent).toBe('+4s');
  });

  it('highlights the ingredients a step mentions, even when Marathi inflects them', () => {
    const ings = [
      { id: 'a', name_display: 'कांदा' },
      { id: 'b', name_display: 'शेंगदाणे' },
      { id: 'c', name_display: 'मीठ' },
    ] as Parameters<typeof ingredientsInStep>[1];
    const step = { instruction_display: 'मग शेंगदाणे आणि कांदे परता.' } as Parameters<typeof ingredientsInStep>[0];
    expect(ingredientsInStep(step, ings).map((i) => i.id)).toEqual(['a', 'b']);
  });
});

describe('Sharing', () => {
  it('WhatsApp text carries the recipe and the confirmed allergens', async () => {
    await open('/recipes/r-kande-pohe', 'learner');
    const href = screen.getByRole('link', { name: 'Send on WhatsApp' }).getAttribute('href')!;
    const text = decodeURIComponent(href.split('text=')[1]!);
    expect(text).toContain('*कांदे पोहे*');
    expect(text).toContain('Peanuts');
    expect(text).toContain('Shared from Unmeasured');
    // Learners can send text, but not make links.
    expect(screen.queryByRole('heading', { name: 'Share link' })).toBeNull();
  });

  it('owner creates a link, the public page shows it without audio, and revoking kills it', async () => {
    const user = userEvent.setup();
    const repo = createDemoRepo();
    await open('/recipes/r-kande-pohe', 'owner', repo);
    const panel = screen.getByRole('heading', { name: 'Share link' }).closest('div')!;
    expect((within(panel).getByRole('checkbox', { name: "The cook's voice recordings" }) as HTMLInputElement).checked).toBe(false);
    await user.click(within(panel).getByRole('button', { name: 'Create share link' }));
    const url = ((await screen.findByLabelText('Link')) as HTMLInputElement).value;
    const token = url.split('/share/')[1]!;
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    expect(await seriousViolations()).toEqual([]);

    const pub = await repo.readPublicShare(token);
    expect(pub?.title).toBe('कांदे पोहे');
    expect(pub?.steps.every((s) => !('audio_media_id' in s))).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Turn off link' }));
    await waitFor(() => expect(screen.getByTestId('share-status').textContent).toBe('Link turned off. It no longer works for anyone.'));
    cleanup();

    await open(`/share/${token}`, 'owner', repo);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('This link no longer works');
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
  });

  it('a live link opens for anyone, with the allergens the family confirmed', async () => {
    const repo = createDemoRepo();
    setDemoRole('owner');
    const s = await repo.manageShareLink('r-kande-pohe', 'create');
    await open(`/share/${s.share_token}`, 'learner', repo);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('कांदे पोहे');
    expect(screen.getByText(/Peanuts/)).toBeTruthy();
    expect(await seriousViolations()).toEqual([]);
  });
});

describe('Account safety', () => {
  it('an owner of a shared vault must transfer or type the vault name before deleting', async () => {
    const user = userEvent.setup();
    await open('/settings', 'owner');
    await user.click(screen.getByRole('button', { name: 'Delete my account' }));
    expect((await screen.findByRole('alert')).textContent).toBe("You own Aaji's Kitchen, and other family members use it.");
    const confirm = screen.getByRole('button', { name: 'Delete my account and the vault' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.type(screen.getByLabelText(/type its name/), 'Aaji');
    expect(confirm.disabled).toBe(true);
    await user.type(screen.getByLabelText(/type its name/), "'s Kitchen");
    expect(confirm.disabled).toBe(false);
    expect(await seriousViolations()).toEqual([]);
    await user.click(confirm);
    expect(await screen.findByText(/Your account deletion is scheduled/)).toBeTruthy();
  });

  it('after transferring ownership, deletion goes straight through', async () => {
    const user = userEvent.setup();
    await open('/settings', 'owner');
    const transfer = (await screen.findByRole('button', { name: 'Transfer ownership' })) as HTMLButtonElement;
    await user.selectOptions(screen.getByLabelText('New owner'), 'demo-aai');
    expect(transfer.disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: /become the vault's main owner/ }));
    await user.click(transfer);
    expect(await screen.findByText('Aai is now the owner.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete my account' }));
    expect(await screen.findByText(/Your account deletion is scheduled/)).toBeTruthy();
  });

  it('learners and contributors see no export or transfer, but can delete their own account', async () => {
    await open('/settings', 'learner');
    expect(screen.queryByRole('button', { name: 'Download everything' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Transfer ownership' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete my account' })).toBeTruthy();
  });

  it('Download everything builds a ZIP with every recipe', async () => {
    const user = userEvent.setup();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await open('/settings', 'owner');
    await user.click(screen.getByRole('button', { name: 'Download everything' }));
    await waitFor(() => expect(screen.getByTestId('export-status').textContent).toMatch(/^Downloaded \d+ recipes and \d+ files\.$/));
    expect(click).toHaveBeenCalled();

    setDemoRole('owner');
    const repo = createDemoRepo();
    const vault = (await repo.listVaults()).find((v) => v.id === DEMO_VAULT_ID)!;
    const r = await exportVault(repo, vault);
    const files = unzipSync(new Uint8Array(await r.blob.arrayBuffer()));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['unmeasured-export.json', 'README.txt']));
    const json = JSON.parse(strFromU8(files['unmeasured-export.json']!));
    expect(json.format).toBe(EXPORT_FORMAT);
    const pohe = json.recipes.find((x: { id: string }) => x.id === 'r-kande-pohe');
    expect(pohe.published_revision.recipe.confirmed_allergens).toEqual(['peanut']);
    expect(json.recipes.length).toBe(r.recipes);
  });
});
