import axios from 'axios';
import { createPinia, setActivePinia } from 'pinia';
import { locale as designSystemLocale } from '@n8n/design-system';
import { i18n, setLanguage } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { applyLocale, loadUiCatalog } from '@/app/init/uiCatalog';
import { registerTimeAgoLocale } from '@/app/utils/timeAgoLocale';

vi.mock('@/app/utils/timeAgoLocale', () => ({ registerTimeAgoLocale: vi.fn() }));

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
		expect(options).toEqual({ credentials: 'omit', signal: expect.any(AbortSignal) });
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

	describe('applyLocale()', () => {
		beforeEach(() => {
			useSettingsStore().settings.availableLocales = [
				{ code: 'en' },
				{ code: 'de', uiCatalogUrl: 'locales/de.6fa8ce5ab2f85192.json' },
				{ code: 'fr', uiCatalogUrl: 'locales/fr.0e5bd3f1d1a8c2b4.json' },
			];
			useRootStore().setDefaultLocale('de');
			fetchMock.mockImplementation(
				async (url) =>
					new Response(
						String(url).includes('/fr.')
							? '{"generic.save":"Enregistrer"}'
							: '{"generic.save":"Speichern"}',
					),
			);
		});

		it('shows the language of the user', async () => {
			await applyLocale('fr');

			expect(i18n.baseText('generic.save')).toBe('Enregistrer');
		});

		it.each([
			['the user has no language', undefined],
			['the language of the user is not available', 'es'],
		])('shows the default language when %s', async (_, userLocale) => {
			await applyLocale(userLocale);

			expect(i18n.baseText('generic.save')).toBe('Speichern');
		});

		it('shows English for the language "en" after another language', async () => {
			await applyLocale('fr');

			await applyLocale('en');

			expect(i18n.baseText('generic.save')).toBe('Save');
		});

		it('loads the catalog of a language that is set without its catalog', async () => {
			useSettingsStore().settings.availableLocales.push({
				code: 'nl',
				uiCatalogUrl: 'locales/nl.5c1f0b2e9a7d3e48.json',
			});
			useRootStore().setDefaultLocale('nl');
			// App.vue sets the default locale as soon as the settings load.
			setLanguage('nl');

			await applyLocale();

			expect(i18n.baseText('generic.save')).toBe('Speichern');
		});

		it('keeps the default language when it has no catalog', async () => {
			useSettingsStore().settings.availableLocales = [{ code: 'en' }];
			// App.vue sets the default locale as soon as the settings load.
			setLanguage('de');

			await applyLocale();

			expect(i18n.locale).toBe('de');
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it('shows the default language when the catalog of the user language does not load', async () => {
			fetchMock.mockImplementation(async (url) => {
				if (String(url).includes('/fr.')) throw new TypeError('Failed to fetch');
				return new Response('{"generic.save":"Speichern"}');
			});

			await applyLocale('fr');

			expect(i18n.locale).toBe('de');
			expect(i18n.baseText('generic.save')).toBe('Speichern');
		});

		it('switches the request, design-system and time-ago language with the user language', async () => {
			const useDesignSystemLocale = vi.spyOn(designSystemLocale, 'use');

			await applyLocale('fr');

			expect(axios.defaults.headers.common['Accept-Language']).toBe('fr');
			expect(useDesignSystemLocale).toHaveBeenCalledWith('fr');
			expect(registerTimeAgoLocale).toHaveBeenCalledWith('fr');
		});

		it('shows the default language when the catalog request takes too long', async () => {
			const timeout = new AbortController();
			const createTimeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
			fetchMock.mockImplementation(async (url, options) => {
				if (!String(url).includes('/fr.')) return new Response('{"generic.save":"Speichern"}');
				return await new Promise((_, reject) =>
					options?.signal?.addEventListener('abort', () => reject(new Error('Timeout'))),
				);
			});

			const applying = applyLocale('fr');
			timeout.abort();
			await applying;

			expect(createTimeout).toHaveBeenCalledWith(10_000);
			expect(i18n.locale).toBe('de');
		});

		it('keeps a newer language that needed a request when an older request finishes later', async () => {
			let answerFrench = (_: Response) => {};
			fetchMock.mockImplementation(async (url) => {
				if (!String(url).includes('/fr.')) return new Response('{"generic.save":"Speichern"}');
				return await new Promise<Response>((resolve) => (answerFrench = resolve));
			});

			const applyingFrench = applyLocale('fr');
			await applyLocale();
			answerFrench(new Response('{"generic.save":"Enregistrer"}'));
			await applyingFrench;

			expect(i18n.locale).toBe('de');
			expect(i18n.baseText('generic.save')).toBe('Speichern');
		});

		it('keeps a newer language that was already shown when an older request finishes later', async () => {
			await applyLocale();
			let answerFrench = (_: Response) => {};
			fetchMock.mockImplementation(
				async () => await new Promise<Response>((resolve) => (answerFrench = resolve)),
			);

			const applyingFrench = applyLocale('fr');
			await applyLocale();
			answerFrench(new Response('{"generic.save":"Enregistrer"}'));
			await applyingFrench;

			expect(i18n.locale).toBe('de');
		});

		it('sends no request for the language that the editor already shows', async () => {
			await applyLocale('fr');

			await applyLocale('fr');

			expect(fetchMock).toHaveBeenCalledTimes(1);
		});
	});
});
