import { useTranslation } from 'react-i18next';
import { LANGUAGE_NAMES, setUiLang, UI_LANGS, type UiLang } from '../i18n';
import { cn } from '../lib/utils';

/** Radio group of the 5 UI languages, each shown in its own script with a matching lang attribute. */
export function LanguageSwitcher({ labelledBy }: { labelledBy: string }) {
  const { i18n } = useTranslation();
  const current = i18n.language as UiLang;
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {UI_LANGS.map((l) => {
        const selected = l === current;
        return (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={selected}
            lang={l}
            onClick={() => void setUiLang(l)}
            className={cn(
              'min-h-12 rounded-lg border-2 px-3 text-base font-semibold transition-colors',
              selected ? 'border-primary-strong bg-accent text-accent-foreground' : 'border-input bg-card text-foreground hover:bg-sunken',
            )}
          >
            {LANGUAGE_NAMES[l]}
          </button>
        );
      })}
    </div>
  );
}
