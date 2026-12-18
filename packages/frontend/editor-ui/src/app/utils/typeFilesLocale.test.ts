import { createPinia, setActivePinia } from 'pinia';
import type { User } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { getTypeFilesLocale } from '@/app/utils/typeFilesLocale';

describe('getTypeFilesLocale()', () => {
	const signInWithLocale = (locale?: string) => {
		const usersStore = useUsersStore();
		usersStore.addUsers([{ id: '1', settings: { locale } } as User]);
		usersStore.currentUserId = '1';
	};

	beforeEach(() => {
		// The root store reads the n8n base path when it is created.
		vi.stubGlobal('BASE_PATH', '/');
		setActivePinia(createPinia());
		useSettingsStore().settings.availableLocales = [{ code: 'en' }, { code: 'es' }, { code: 'fr' }];
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each([
		['a language that the instance offers', 'es', 'es'],
		['English, which has no translated files', 'en', undefined],
		['a language that the instance does not offer', 'de', undefined],
	])('for a default locale of %s (%s) returns %s', (_case, defaultLocale, expected) => {
		useRootStore().setDefaultLocale(defaultLocale);

		expect(getTypeFilesLocale()).toBe(expected);
	});

	it.each([
		['a language that the instance offers', 'fr', 'fr'],
		['English', 'en', undefined],
		['a language that the instance does not offer, which gives the default locale', 'de', 'es'],
		['no language, which gives the default locale', undefined, 'es'],
	])('for a user language of %s (%s) returns %s', (_case, userLocale, expected) => {
		useRootStore().setDefaultLocale('es');
		signInWithLocale(userLocale);

		expect(getTypeFilesLocale()).toBe(expected);
	});

	it('returns nothing when the settings did not load', () => {
		useRootStore().setDefaultLocale('es');
		useSettingsStore().settings = {} as ReturnType<typeof useSettingsStore>['settings'];

		expect(getTypeFilesLocale()).toBeUndefined();
	});
});
