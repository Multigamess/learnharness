/**
 * INTERFACE LANGUAGE (i18n wave): the app speaks English or French.
 *
 * English is the source: the text in the code IS the key, so an untranslated
 * string shows in English instead of as a broken key, and a screen can be
 * translated one string at a time. The French dictionary (i18n/fr.ts) maps
 * each English source to its French; `tests/i18n.test.ts` fails when a
 * string wrapped in `t()` has no French.
 *
 * Two conventions keep keys honest:
 * - Values are positional: "Page {0} of {1}". French may reorder them.
 * - The same English word can need two French ones ("Save" a file, "Save"
 *   to the bank). A key may end in `##context`; the suffix is never shown.
 *
 * Pure and browser-safe.
 */
import { FR } from "./i18n/fr.ts";

export const LOCALES = ["en", "fr"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
/** Each language under its own name, for the switch. */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = { en: "English", fr: "Français" };

export function isLocale(value: unknown): value is Locale {
	return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

export type TranslationValues = readonly (string | number)[];

const CONTEXT_MARK = "##";
const DICTIONARIES: Readonly<Record<Exclude<Locale, "en">, Readonly<Record<string, string>>>> = { fr: FR };

/** The English a key shows: the key without its `##context`. */
export function sourceText(key: string): string {
	const mark = key.indexOf(CONTEXT_MARK);
	return mark < 0 ? key : key.slice(0, mark);
}

/** Fill `{0}`, `{1}`… A placeholder without a value is left as written. */
export function formatMessage(template: string, values?: TranslationValues): string {
	if (!values || values.length === 0) return template;
	return template.replace(/\{(\d+)\}/g, (placeholder, index: string) => {
		const value = values[Number(index)];
		return value === undefined ? placeholder : String(value);
	});
}

export function translate(locale: Locale, key: string, values?: TranslationValues): string {
	const template = locale === "en" ? sourceText(key) : DICTIONARIES[locale][key] ?? sourceText(key);
	return formatMessage(template, values);
}

/** English counts one thing in the singular; French also counts zero that way. */
export function isSingular(locale: Locale, count: number): boolean {
	return locale === "fr" ? Math.abs(count) < 2 : count === 1;
}

/** "3 questions", "1 question": the count, then the noun in the right number. */
export function translateCount(locale: Locale, count: number, one: string, other: string): string {
	return `${count} ${translate(locale, isSingular(locale, count) ? one : other)}`;
}

/** Does the dictionary of `locale` know this key? English knows every key. */
export function hasTranslation(locale: Locale, key: string): boolean {
	return locale === "en" || Object.hasOwn(DICTIONARIES[locale], key);
}
