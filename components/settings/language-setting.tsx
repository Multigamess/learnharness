"use client";

/**
 * Settings → General → Language (i18n wave): English or French for the
 * whole interface. The choice is saved in the settings record, then the app
 * switches at once; Settings reopens on this section after the switch.
 */
import { LOCALE_NAMES, LOCALES, type Locale } from "@/src/core";
import { t, useLocale } from "@/components/i18n";
import { SettingsRow, SettingsSegmentedControl } from "@/components/settings/controls";

const OPTIONS = LOCALES.map((value) => ({ value, label: LOCALE_NAMES[value] }));

export function LanguageSetting({ language, onChange }: {
	language: Locale;
	/** Save the choice. False when the write was refused: the app then keeps its language. */
	onChange: (language: Locale) => Promise<boolean>;
}) {
	const { setLocale } = useLocale();
	return (
		<SettingsRow label={t("Language")} testid="row-language"
			hint={t("The language of the interface. Screens not translated yet stay in English. The companion still answers in the language you write in.")}>
			<SettingsSegmentedControl label={t("Language")} options={OPTIONS} value={language} testidPrefix="language"
				onChange={(next) => {
					if (next === language) return;
					void onChange(next).then((saved) => { if (saved) setLocale(next, "general"); });
				}} />
		</SettingsRow>
	);
}
