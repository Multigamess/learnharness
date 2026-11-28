"use client";

/**
 * The interface language on the client (i18n wave).
 *
 * `t("English source")` returns the string in the current language. It is a
 * plain function, not a hook, so helpers and memoized components can call it
 * anywhere inside a render or a handler. Never call it at module scope: a
 * constant built when the file loads would keep the language of that moment.
 * Keep such constants in English and translate where they are shown.
 *
 * Switching language remounts the app under the provider, so every screen
 * re-reads its strings. That is the price of a hook-free `t`, and a language
 * switch is rare enough to pay it.
 */
import { createContext, Fragment, useCallback, useContext, useMemo, useState } from "react";
import { DEFAULT_LOCALE, translate, translateCount, type Locale, type TranslationValues } from "@/src/core";

let current: Locale = DEFAULT_LOCALE;

/** The string in the current interface language. The English text is the key. */
export function t(key: string, values?: TranslationValues): string {
	return translate(current, key, values);
}

/** A count with its noun: `tn(3, "question", "questions")` gives "3 questions". */
export function tn(count: number, one: string, other: string): string {
	return translateCount(current, count, one, other);
}

/** The current language, for code that formats dates or numbers. */
export function currentLocale(): Locale {
	return current;
}

const REOPEN_SETTINGS_KEY = "lh-reopen-settings";

/** The Settings section to reopen after a language switch remounted the app, if any. Reading it clears it. */
export function takeSettingsToReopen(): string | null {
	try {
		const section = window.sessionStorage.getItem(REOPEN_SETTINGS_KEY);
		if (section !== null) window.sessionStorage.removeItem(REOPEN_SETTINGS_KEY);
		return section;
	} catch {
		return null;
	}
}

interface LocaleControl {
	locale: Locale;
	/** Show the app in this language now. `reopenSettings` names the Settings
	 *  section to bring back once the app has remounted. Saving the choice is
	 *  the caller's business. */
	setLocale: (locale: Locale, reopenSettings?: string) => void;
}

const LocaleContext = createContext<LocaleControl>({ locale: DEFAULT_LOCALE, setLocale: () => {} });

export function LocaleProvider({ initial, children }: { initial: Locale; children: React.ReactNode }) {
	const [locale, setLocaleState] = useState(initial);
	// Set while this provider renders, before any screen under it does.
	current = locale;
	const setLocale = useCallback((next: Locale, reopenSettings?: string) => {
		if (reopenSettings) { try { window.sessionStorage.setItem(REOPEN_SETTINGS_KEY, reopenSettings); } catch { /* the dialog simply stays closed */ } }
		document.documentElement.lang = next;
		setLocaleState(next);
	}, []);
	const control = useMemo(() => ({ locale, setLocale }), [locale, setLocale]);
	return (
		<LocaleContext.Provider value={control}>
			<Fragment key={locale}>{children}</Fragment>
		</LocaleContext.Provider>
	);
}

export function useLocale(): LocaleControl {
	return useContext(LocaleContext);
}
