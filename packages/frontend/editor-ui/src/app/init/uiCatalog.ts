import axios from 'axios';
import { locale as designSystemLocale } from '@n8n/design-system';
import { i18n, loadLanguage, setLanguage } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { isRecord } from '@n8n/utils/is-record';

import { registerTimeAgoLocale } from '@/app/utils/timeAgoLocale';

const CATALOG_TIMEOUT_MS = 10_000;

// App.vue sets the default locale without its catalog, so `i18n.locale` does not prove a load.
let loadedLocale = 'en';
let latestRequest = 0;

/** Switches each part of the editor that shows translated text to the locale. */
export function switchLocale(code: string) {
	setLanguage(code);
	// The backend translates node and credential text into the language of the request.
	axios.defaults.headers.common['Accept-Language'] = code;
	void designSystemLocale.use(code);
	registerTimeAgoLocale(code);
}

/**
 * Loads the UI translations that the instance offers for a locale, and switches to the locale.
 * A locale without translations shows English text. When the request fails, the editor shows the
 * default locale.
 *
 * The instance offers translations only in canvas-only mode with a locales folder. In each
 * other case no language has a catalog URL, and this function sends no request.
 */
export async function loadUiCatalog(code: string): Promise<void> {
	const request = ++latestRequest;
	if (code === loadedLocale && code === i18n.locale) return;

	const availableLocales = useSettingsStore().settings.availableLocales ?? [];
	const url = availableLocales.find((locale) => locale.code === code)?.uiCatalogUrl;
	if (!url) {
		// Keep the locale: the backend can translate node and credential text for it.
		switchLocale(code);
		loadedLocale = code;
		return;
	}

	try {
		// The URL is relative to the n8n base URL, which can be relative to the page.
		const baseUrl = new URL(useRootStore().baseUrl, window.location.href);
		// The file is public, so the request needs no credentials.
		const response = await fetch(new URL(url, baseUrl), {
			credentials: 'omit',
			signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);

		const messages: unknown = await response.json();
		if (!isRecord(messages)) throw new Error('The response is not a JSON object');

		// A later call chose another locale while this request ran.
		if (request !== latestRequest) return;
		loadLanguage(code, messages);
		switchLocale(code);
		loadedLocale = code;
	} catch (error) {
		console.error(`Failed to load the translations for the locale "${code}"`, error);
		if (request !== latestRequest) return;
		await showDefaultLocale(code);
	}
}

async function showDefaultLocale(failedCode: string) {
	const { defaultLocale } = useRootStore();
	if (failedCode !== defaultLocale) {
		await loadUiCatalog(defaultLocale);
		return;
	}
	switchLocale(defaultLocale);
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
	await loadUiCatalog(code);
}
