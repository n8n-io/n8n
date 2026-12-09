import { createPinia, setActivePinia } from 'pinia';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { getTypeFilesLocale } from '@/app/utils/typeFilesLocale';

describe('getTypeFilesLocale()', () => {
	beforeEach(() => {
		// The root store reads the n8n base path when it is created.
		vi.stubGlobal('BASE_PATH', '/');
		setActivePinia(createPinia());
		useSettingsStore().settings.availableLocales = [{ code: 'en' }, { code: 'es' }];
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each([
		['a language that the instance offers', 'es', 'es'],
		['English, which has no translated files', 'en', undefined],
		['a language that the instance does not offer', 'de', undefined],
	])('for %s (%s) returns %s', (_case, defaultLocale, expected) => {
		useRootStore().setDefaultLocale(defaultLocale);

		expect(getTypeFilesLocale()).toBe(expected);
	});

	it('returns nothing when the settings did not load', () => {
		useRootStore().setDefaultLocale('es');
		useSettingsStore().settings = {} as ReturnType<typeof useSettingsStore>['settings'];

		expect(getTypeFilesLocale()).toBeUndefined();
	});
});
