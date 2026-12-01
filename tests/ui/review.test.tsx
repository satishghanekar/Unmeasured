// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/app/App';
import { getDb } from '../../src/db/cache';
import { createDemoRepo, resetDemoData, setDemoRole } from '../../src/demo/demoRepo';
import i18n, { initI18n } from '../../src/i18n';
import { setAllergens, setTitle, editStepInstruction } from '../../src/review/draftOps';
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
});

async function open(path: string, role: 'owner' | 'contributor' | 'learner' = 'contributor') {
  setDemoRole(role);
  window.history.pushState({}, '', path);
  render(<App />);
  await screen.findByRole('heading', { level: 1 });
}

describe('Review screen', () => {
  it('shows provenance on every field, nothing pre-checked, and no axe problems', async () => {
    await open('/recipes/r-modak/review');
    await screen.findByLabelText('Recipe name');
    expect(screen.getByText('23 things still to check')).toBeTruthy();
    expect(screen.getAllByText(/AI guess · check/).length).toBeGreaterThan(0);
    // Allergens are never filled in by the AI.
    expect(screen.queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
    expect(screen.getAllByRole('checkbox')).toHaveLength(11);
    expect((screen.getByRole('button', { name: /Publish/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Double-check compounded hing/)).toBeTruthy();
    expect(await seriousViolations()).toEqual([]);
  });

  it('"Looks right" verifies an ingredient without changing its source', async () => {
    const user = userEvent.setup();
    await open('/recipes/r-modak/review');
    await screen.findByLabelText('Recipe name');
    await user.click(screen.getByRole('button', { name: 'ओलं खोबरं looks right' }));
    expect(screen.getByText('19 things still to check')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'ओलं खोबरं looks right' })).toBeNull();
  });

  it('answering a question saves just that field, and "nobody knows" is honest', async () => {
    const user = userEvent.setup();
    await open('/recipes/r-modak/review');
    await screen.findByLabelText('Recipe name');
    await user.click(screen.getByRole('button', { name: 'Smooth and doesn’t stick to the hand' }));
    await waitFor(() => expect(screen.getByTestId('review-announcer').textContent).toBe('Answer saved.'));
    expect(screen.queryByText('How does the dough look or feel when the ukad is ready?')).toBeNull();
    expect(screen.getByText('Smooth and doesn’t stick to the hand')).toBeTruthy(); // now a cue on step 2

    await user.click(screen.getByRole('button', { name: 'Nobody knows anymore' }));
    await waitFor(() => expect(screen.getByText('No open questions.')).toBeTruthy());
    const saved = (await createDemoRepo().getRecipe('r-modak'))!.draft!;
    expect(saved.clarifying_questions).toEqual([]);
    expect(saved.steps[1]!.sensory_cues[0]!.provenance).toEqual({ source: 'clarified', resolution: 'verified' });
    expect(saved.ingredients[2]!.provenance.quantity_original).toEqual({ source: 'clarified', resolution: 'accepted_unknown' });
  });

  it('a concurrent edit opens the Diff dialog and loses nobody’s work', async () => {
    const user = userEvent.setup();
    await open('/recipes/r-modak/review');
    const title = await screen.findByLabelText('Recipe name');
    await user.clear(title);
    await user.type(title, 'Modak, Aaji style');

    // Meanwhile someone else saves a different title AND a step change.
    const other = createDemoRepo();
    const theirs = (await other.getRecipe('r-modak'))!;
    const r = await other.saveDraft('r-modak', theirs.draft_version, editStepInstruction(setTitle(theirs.draft!, 'Ukadiche modak'), 'step-3', 'मोदक 15 मिनिटं वाफवा.'));
    expect(r.ok).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: 'Someone else changed this draft' });
    expect(within(dialog).getByText('Modak, Aaji style')).toBeTruthy();
    expect(within(dialog).getByText('Ukadiche modak')).toBeTruthy();
    expect(await seriousViolations()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Save with these choices' }));

    await waitFor(async () => {
      const saved = (await other.getRecipe('r-modak'))!.draft!;
      expect(saved.title).toBe('Modak, Aaji style'); // mine, as chosen
      expect(saved.steps[2]!.instruction_display).toBe('मोदक 15 मिनिटं वाफवा.'); // theirs, kept automatically
    });
  });

  it('publishes only after the allergen check, then shows the published allergens', async () => {
    const user = userEvent.setup();
    await open('/recipes/r-modak/review');
    await screen.findByLabelText('Recipe name');
    await user.click(screen.getByRole('checkbox', { name: 'Milk (incl. ghee, butter, curd)' }));
    expect((screen.getByRole('button', { name: /Publish/ }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: "I've checked every ingredient for allergens" }));
    await user.click(screen.getByRole('button', { name: /Publish/ }));
    expect(await screen.findByText('Published. The family can cook from it now.')).toBeTruthy();
    expect(screen.getByTestId('published-allergens').textContent).toBe('Contains: Milk (incl. ghee, butter, curd)');
  });

  it('learners cannot open the review screen', async () => {
    await open('/recipes/r-modak/review', 'learner');
    expect(screen.getByText("Learners can read recipes but can't change them.")).toBeTruthy();
  });
});

describe('Recipe page', () => {
  it('a newer draft never changes the published allergen banner', async () => {
    const repo = createDemoRepo();
    const pohe = (await repo.getRecipe('r-kande-pohe'))!;
    const draft = setAllergens({ ...pohe.published!.snapshot, title: 'Kande pohe v3' }, ['milk'], false);
    expect((await repo.saveDraft('r-kande-pohe', pohe.draft_version, draft)).ok).toBe(true);

    await open('/recipes/r-kande-pohe', 'owner');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('कांदे पोहे');
    expect(screen.getByTestId('published-allergens').textContent).toBe('Contains: Peanuts');
    expect(screen.getByText(/Someone is checking a newer draft/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Check the draft' })).toBeTruthy();
    expect(await seriousViolations()).toEqual([]);
  });

  it('learners can switch the language; quantities stay as the cook said them', async () => {
    const user = userEvent.setup();
    await open('/recipes/r-kande-pohe', 'learner');
    expect(screen.queryByRole('link', { name: 'Check the draft' })).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'English' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Kande pohe' })).toBeTruthy();
    expect(screen.getByText('turmeric')).toBeTruthy(); // glossary-backed name
    expect(screen.getByText('अर्धा छोटा चमचा')).toBeTruthy();
    expect(screen.getByText(/Translated by AI/)).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'As Aaji said it' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'कांदे पोहे' })).toBeTruthy();
  });
});
