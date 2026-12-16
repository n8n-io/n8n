import { createPinia, setActivePinia } from 'pinia';
import { i18n, setLanguage } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { loadUiCatalog } from '@/app/init/uiCatalog';

describe('loadUiCatalog()', () => {
	const fetchMock = vi.fn<typeof fetch>();
	let consoleError: ReturnType<typeof vi.spyOn>;

	const respondWith = (body: string, status = 200) =>
		fetchMock.mockResolvedValue(new Response(body, { status }));

	beforeEach(() => {
		// The root store reads the n8n base path when it is created.
		vi.stubGlobal('BASE_PATH', '/n8n/');
		setActivePinia(createPinia());
		useSettingsStore().settings.availableLocales = [
			{ code: 'en' },
			{ code: 'de', uiCatalogUrl: 'locales/de.6fa8ce5ab2f85192.json' },
			{ code: 'es' },
		];
		vi.stubGlobal('fetch', fetchMock);
		consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	afterEach(() => {
		setLanguage('en');
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		fetchMock.mockReset();
	});

	it('shows the translation of a key in the catalog and English for each other key', async () => {
		respondWith('{"generic.save":"Speichern"}');

		await loadUiCatalog('de');

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, options] = fetchMock.mock.calls[0];
		expect(String(url)).toBe(`${window.location.origin}/n8n/locales/de.6fa8ce5ab2f85192.json`);
		expect(options).toEqual({ credentials: 'omit' });
		expect(i18n.baseText('generic.save')).toBe('Speichern');
		expect(i18n.baseText('generic.cancel')).toBe('Cancel');
		expect(document.documentElement.getAttribute('lang')).toBe('de');
	});

	it.each(['en', 'es', 'fr'])(
		'sends no request for the locale "%s", which has no catalog',
		async (code) => {
			await loadUiCatalog(code);

			expect(fetchMock).not.toHaveBeenCalled();
			expect(i18n.baseText('generic.save')).toBe('Save');
		},
	);

	it.each([
		['the server answers 404', () => respondWith('', 404)],
		['the response is not a JSON object', () => respondWith('["Speichern"]')],
		['the request fails', () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))],
	])('keeps English and does not throw when %s', async (_, arrange) => {
		arrange();

		await loadUiCatalog('de');

		expect(i18n.baseText('generic.save')).toBe('Save');
		expect(consoleError).toHaveBeenCalledWith(
			'Failed to load the translations for the locale "de"',
			expect.any(Error),
		);
	});

	it('does not throw when the settings did not load', async () => {
		useSettingsStore().settings = {} as never;

		await expect(loadUiCatalog('de')).resolves.toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
