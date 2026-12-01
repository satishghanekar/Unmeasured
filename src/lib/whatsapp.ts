/** Plain-text recipe for WhatsApp (SPEC §3): *bold* title, bullet ingredients, numbered steps. */
import type { RecipeDraft } from '../schemas/draft';

export interface WhatsAppLabels {
  from: (cook: string) => string;
  ingredients: string;
  method: string;
  cue: (type: string) => string;
  allergens?: string | null;
  footer: string;
}

export function whatsAppText(snap: Pick<RecipeDraft, 'title' | 'ingredients' | 'steps'>, cook: string | null, l: WhatsAppLabels): string {
  const lines = [`*${snap.title}*`];
  if (cook) lines.push(`_${l.from(cook)}_`);
  lines.push('', `*${l.ingredients}*`);
  for (const i of snap.ingredients) lines.push(`• ${i.name_display}${i.quantity_original ? ` — ${i.quantity_original}` : ''}`);
  lines.push('', `*${l.method}*`);
  for (const s of snap.steps) {
    lines.push(`${s.step_number}. ${s.instruction_display}`);
    for (const c of s.sensory_cues) if (c.text) lines.push(`   ${l.cue(c.type)}: ${c.text}`);
  }
  if (l.allergens) lines.push('', l.allergens);
  lines.push('', l.footer);
  return lines.join('\n');
}

export const whatsAppUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;
