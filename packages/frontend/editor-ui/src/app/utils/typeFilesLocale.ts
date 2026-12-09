import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';

/**
 * Returns the language of the node and credential type files to request. Returns nothing when
 * the English files apply: the editor shows English, or the instance has no translated files
 * for the language.
 */
export function getTypeFilesLocale(): string | undefined {
	const { defaultLocale } = useRootStore();
	if (defaultLocale === 'en') return undefined;

	// The settings are empty if their request failed.
	const availableLocales = useSettingsStore().settings.availableLocales ?? [];

	return availableLocales.some(({ code }) => code === defaultLocale) ? defaultLocale : undefined;
}
