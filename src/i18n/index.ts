/**
 * i18next setup. All 5 UI bundles are imported statically so they ship inside the
 * precached app bundle and work offline (SPEC §1 "Offline UI bundles").
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import gu from './locales/gu.json';
import hi from './locales/hi.json';
import mr from './locales/mr.json';
import te from './locales/te.json';

export const UI_LANGS = ['en', 'mr', 'hi', 'te', 'gu'] as const;
export type UiLang = (typeof UI_LANGS)[number];

/** Each language's own name, shown in its own script in the language picker. */
export const LANGUAGE_NAMES: Record<UiLang, string> = {
  en: 'English',
  mr: 'मराठी',
  hi: 'हिन्दी',
  te: 'తెలుగు',
  gu: 'ગુજરાતી',
};

export const LANG_STORAGE_KEY = 'unmeasured:ui_lang';

export function isUiLang(v: unknown): v is UiLang {
  return typeof v === 'string' && (UI_LANGS as readonly string[]).includes(v);
}

function readStoredLang(): UiLang | null {
  try {
    const v = globalThis.localStorage?.getItem(LANG_STORAGE_KEY);
    return isUiLang(v) ? v : null;
  } catch {
    return null;
  }
}

function detectLang(): UiLang {
  const stored = readStoredLang();
  if (stored) return stored;
  const nav = globalThis.navigator?.languages ?? [];
  for (const l of nav) {
    const base = l.split('-')[0];
    if (isUiLang(base)) return base;
  }
  return 'en';
}

/** Keep <html lang> in sync so VoiceOver/TalkBack pronounce the UI correctly (SPEC §3). */
function applyDocumentLang(lang: string) {
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}

export async function initI18n(lang: UiLang = detectLang()) {
  if (!i18n.isInitialized) {
    i18n.on('languageChanged', applyDocumentLang);
    await i18n.use(initReactI18next).init({
      resources: { en: { translation: en }, mr: { translation: mr }, hi: { translation: hi }, te: { translation: te }, gu: { translation: gu } },
      lng: lang,
      fallbackLng: 'en',
      supportedLngs: [...UI_LANGS],
      interpolation: { escapeValue: false }, // React already escapes
      returnNull: false,
    });
  }
  applyDocumentLang(i18n.language);
  return i18n;
}

export async function setUiLang(lang: UiLang) {
  try {
    globalThis.localStorage?.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    /* private mode: still switch for this session */
  }
  await i18n.changeLanguage(lang);
}

export default i18n;
