// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/app/App';
import { getDb } from '../../src/db/cache';
import { setDemoRole } from '../../src/demo/demoRepo';
import i18n, { initI18n, setUiLang } from '../../src/i18n';
import { seriousViolations } from './axe';

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(async () => {
  sessionStorage.clear();
  localStorage.clear();
  await getDb().open();
  await Promise.all(getDb().tables.map((t) => t.clear()));
  await i18n.changeLanguage('en');
});

async function renderAt(path: string, role: 'owner' | 'contributor' | 'learner' = 'owner') {
  setDemoRole(role);
  window.history.pushState({}, '', path);
  const utils = render(<App />);
  await screen.findByRole('heading', { level: 1 });
  return utils;
}

describe('Vault screen', () => {
  it('lists recipes with their original-language lang attribute', async () => {
    await renderAt('/vault');
    const pohe = await screen.findByText('कांदे पोहे');
    expect(pohe.getAttribute('lang')).toBe('mr');
    expect(screen.getByText('Kande pohe')).toBeTruthy();
    expect(screen.getByText('ગુજરાતી કઢી').getAttribute('lang')).toBe('gu');
    expect(screen.getByText('5 recipes')).toBeTruthy();
  });

  it('searches through the culinary glossary and filters', async () => {
    const user = userEvent.setup();
    await renderAt('/vault');
    await screen.findByText('कांदे पोहे');
    await user.type(screen.getByRole('searchbox', { name: 'Search recipes' }), 'pohe');
    await waitFor(() => expect(screen.getByText('1 recipe')).toBeTruthy());
    await user.clear(screen.getByRole('searchbox'));
    await user.click(screen.getByRole('radio', { name: 'Drafts' }));
    expect(screen.getByText('2 recipes')).toBeTruthy();
  });

  it('labels allergen state with text, not colour alone', async () => {
    await renderAt('/vault');
    await screen.findByText('कांदे पोहे');
    expect(screen.getAllByText('Allergens checked').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Allergens not checked').length).toBe(2);
  });

  it('shows extraction progress', async () => {
    await renderAt('/vault');
    expect(await screen.findByText('Writing up the recipe')).toBeTruthy();
  });

  it.each(['owner', 'contributor', 'learner'] as const)('has no critical/serious axe violations as %s', async (role) => {
    await renderAt('/vault', role);
    await screen.findByText('कांदे पोहे');
    expect(await seriousViolations()).toEqual([]);
  });
});

describe('role gating in the UI', () => {
  it('owners get Capture and Invite', async () => {
    await renderAt('/vault', 'owner');
    await screen.findByText('कांदे पोहे');
    expect(screen.getAllByRole('link', { name: 'Capture' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Invite family' })).toBeTruthy();
  });

  it('contributors can capture but not invite', async () => {
    await renderAt('/vault', 'contributor');
    await screen.findByText('कांदे पोहे');
    expect(screen.getAllByRole('link', { name: 'Capture' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Invite family' })).toBeNull();
  });

  it('learners see neither, and the Capture route explains why', async () => {
    await renderAt('/vault', 'learner');
    await screen.findByText('कांदे पोहे');
    expect(screen.queryByRole('link', { name: 'Capture' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invite family' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Capture a recipe' })).toBeNull();
  });

  it('learners hitting /capture directly are told recording is not for them', async () => {
    await renderAt('/capture', 'learner');
    expect(screen.getByText(/Recording is for contributors and owners/)).toBeTruthy();
  });
});

describe('invite flow (demo backend)', () => {
  it('creates a shareable link and the open dialog is accessible', async () => {
    const user = userEvent.setup();
    await renderAt('/vault', 'owner');
    await screen.findByText('कांदे पोहे');
    await user.click(screen.getByRole('button', { name: 'Invite family' }));
    const dialog = await screen.findByRole('dialog');
    expect(await seriousViolations(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole('radio', { name: /Learner/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Create invite link' }));
    const field = (await within(dialog).findByRole('textbox', { name: 'Invite link' })) as HTMLInputElement;
    expect(field.value).toMatch(/\/invite\/[0-9a-f]{32}$/);
    expect(within(dialog).getByRole('link', { name: 'Send on WhatsApp' }).getAttribute('href')).toContain('wa.me');
  });
});

describe('Settings', () => {
  it('switching language updates text and <html lang>', async () => {
    const user = userEvent.setup();
    await renderAt('/settings');
    await user.click(screen.getByRole('radio', { name: 'मराठी' }));
    await waitFor(() => expect(document.documentElement.lang).toBe('mr'));
    expect(screen.getByRole('heading', { level: 1, name: 'सेटिंग्ज' })).toBeTruthy();
    await act(() => setUiLang('en'));
  });

  it('has no critical/serious axe violations', async () => {
    await renderAt('/settings');
    expect(await seriousViolations()).toEqual([]);
  });

  it('blocks sign-out while a recording is unsynced, then signs out cleanly once it is gone', async () => {
    const user = userEvent.setup();
    await getDb().recording_chunks.put({ sessionId: 's1', seq: 0, mimeType: 'audio/webm', data: new Uint8Array([1]), created_at: 1 });
    await renderAt('/settings');
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText("Some recordings haven't uploaded yet")).toBeTruthy();
    expect(await seriousViolations(dialog)).toEqual([]);
    const discard = within(dialog).getByRole('button', { name: 'Delete them and sign out' }) as HTMLButtonElement;
    expect(discard.disabled).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Stay signed in' }));
    expect(await getDb().recording_chunks.count()).toBe(1);

    await getDb().recording_chunks.clear();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    const confirm = await screen.findByRole('dialog');
    await user.click(within(confirm).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Welcome to Unmeasured' })).toBeTruthy();
    expect(await seriousViolations()).toEqual([]);
  });
});
