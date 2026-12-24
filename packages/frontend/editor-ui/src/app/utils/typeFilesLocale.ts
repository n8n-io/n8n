import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';

import { resolveLocale } from '@/app/init/uiCatalog';

/**
 * Returns the language of the node and credential type files to request: the language that the
 * editor shows to the signed-in user. Returns nothing when the English files apply: the editor
 * shows English, or the instance has no translated files for the language.
 */
export function getTypeFilesLocale(): string | undefined {
	const locale = resolveLocale(useUsersStore().currentUser?.settings?.locale);
	if (locale === 'en') return undefined;

	// The settings are empty if their request failed.
	const availableLocales = useSettingsStore().settings.availableLocales ?? [];

	return availableLocales.some(({ code }) => code === locale) ? locale : undefined;
}
