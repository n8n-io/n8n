import { i18n, loadLanguage, setLanguage } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { isRecord } from '@n8n/utils/is-record';

// App.vue sets the default locale without its catalog, so `i18n.locale` does not prove a load.
let loadedLocale = 'en';

/**
 * Loads the UI translations that the instance offers for a locale, and switches to the locale.
 * A locale without translations shows English text. When the request fails, the editor shows the
 * default locale.
 *
 * The instance offers translations only in canvas-only mode with a locales folder. In each
 * other case no language has a catalog URL, and this function sends no request.
 */
export async function loadUiCatalog(code: string): Promise<void> {
	const availableLocales = useSettingsStore().settings.availableLocales ?? [];
	const url = availableLocales.find((locale) => locale.code === code)?.uiCatalogUrl;
	if (!url) {
		// Keep the locale: the backend can translate node and credential text for it.
		setLanguage(code);
		loadedLocale = code;
		return;
	}

	try {
		// The URL is relative to the n8n base URL, which can be relative to the page.
		const baseUrl = new URL(useRootStore().baseUrl, window.location.href);
		// The file is public, so the request needs no credentials.
		const response = await fetch(new URL(url, baseUrl), { credentials: 'omit' });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);

		const messages: unknown = await response.json();
		if (!isRecord(messages)) throw new Error('The response is not a JSON object');

		loadLanguage(code, messages);
		loadedLocale = code;
	} catch (error) {
		console.error(`Failed to load the translations for the locale "${code}"`, error);
		await showDefaultLocale(code);
	}
}

async function showDefaultLocale(failedCode: string) {
	const { defaultLocale } = useRootStore();
	if (failedCode !== defaultLocale) {
		await loadUiCatalog(defaultLocale);
		return;
	}
	setLanguage(defaultLocale);
	loadedLocale = defaultLocale;
}

/**
 * Shows the editor in the language of the user. Without a user, or when the language of the user
 * is not available, the editor shows the default language.
 */
export async function applyLocale(userLocale?: string): Promise<void> {
	const availableLocales = useSettingsStore().settings.availableLocales ?? [];
	const isAvailable = availableLocales.some((locale) => locale.code === userLocale);
	const code = userLocale && isAvailable ? userLocale : useRootStore().defaultLocale;
	if (code === loadedLocale && code === i18n.locale) return;

	await loadUiCatalog(code);
}
