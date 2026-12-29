import { computed } from 'vue';
import { createI18n } from 'vue-i18n';
import { locale as designSystemLocale } from '@n8n/design-system';
import { i18nInstance, setLanguage } from '@n8n/i18n';
import { DESIGN_SYSTEM_KEY_PREFIX, translateDesignSystemText } from '@/app/init/designSystemI18n';

const TEST_LOCALE = 'de';

describe('translateDesignSystemText()', () => {
	// `mergeLocaleMessage` changes the stored object, so the tests keep a copy and restore a copy.
	const englishMessages = { ...i18nInstance.global.getLocaleMessage('en') };

	beforeAll(() => {
		designSystemLocale.i18n(translateDesignSystemText);
	});

	function useCatalog(messages: Record<string, string>) {
		i18nInstance.global.setLocaleMessage(TEST_LOCALE, messages);
		setLanguage(TEST_LOCALE);
	}

	afterEach(() => {
		i18nInstance.global.setLocaleMessage(TEST_LOCALE, {});
		i18nInstance.global.setLocaleMessage('en', { ...englishMessages });
		setLanguage('en');
	});

	it('shows the translation of a key with the designSystem. prefix', () => {
		useCatalog({ 'designSystem.generic.cancel': 'Abbrechen' });

		expect(designSystemLocale.t('generic.cancel')).toBe('Abbrechen');
	});

	it('shows the English text of the design system when the catalog has no translation', () => {
		useCatalog({ 'designSystem.generic.cancel': 'Abbrechen' });

		expect(translateDesignSystemText('generic.remove')).toBe('generic.remove');
		expect(designSystemLocale.t('generic.remove')).toBe('Remove');
	});

	it('shows the English override of the operator when the language has no translation', () => {
		i18nInstance.global.mergeLocaleMessage('en', { 'designSystem.generic.cancel': 'Dismiss' });
		useCatalog({});

		expect(designSystemLocale.t('generic.cancel')).toBe('Dismiss');
	});

	it('replaces named placeholders', () => {
		useCatalog({ 'designSystem.tags.showMore': '+{count} weitere' });

		expect(designSystemLocale.t('tags.showMore', { count: 3 })).toBe('+3 weitere');
	});

	it('replaces numbered placeholders', () => {
		useCatalog({ 'designSystem.tags.showMore': '+{0} weitere' });

		expect(designSystemLocale.t('tags.showMore', ['3'])).toBe('+3 weitere');
	});

	it('selects the plural form of the translation for the count', () => {
		useCatalog({
			'designSystem.formInput.validator.numbersRequired':
				'Mindestens {minimum} Ziffer | Mindestens {minimum} Ziffern',
		});
		const key = 'formInput.validator.numbersRequired';

		expect(designSystemLocale.t(key, { minimum: 1 }, 1)).toBe('Mindestens 1 Ziffer');
		expect(designSystemLocale.t(key, { minimum: 2 }, 2)).toBe('Mindestens 2 Ziffern');
	});

	it('selects the plural form of a translation with numbered placeholders', () => {
		useCatalog({ 'designSystem.tags.showMore': '+{0} weiterer | +{0} weitere' });

		expect(designSystemLocale.t('tags.showMore', ['1'], 1)).toBe('+1 weiterer');
		expect(designSystemLocale.t('tags.showMore', ['3'], 3)).toBe('+3 weitere');
	});

	it('updates a computed text when the language changes', () => {
		i18nInstance.global.setLocaleMessage(TEST_LOCALE, {
			'designSystem.generic.cancel': 'Abbrechen',
		});
		const text = computed(() => designSystemLocale.t('generic.cancel'));

		expect(text.value).toBe('Cancel');

		setLanguage(TEST_LOCALE);
		expect(text.value).toBe('Abbrechen');

		setLanguage('en');
		expect(text.value).toBe('Cancel');
	});

	it('translates an editor key that the design system does not have', () => {
		useCatalog({ 'settings.users.invalidEmailError': '{email} ist keine gültige E-Mail' });

		expect(
			designSystemLocale.t('settings.users.invalidEmailError', { interpolate: { email: 'a@b' } }),
		).toBe('a@b ist keine gültige E-Mail');
	});

	it('translates an editor key with plain named options or no options', () => {
		useCatalog({
			'settings.users.invalidEmailError': '{email} ist keine gültige E-Mail',
			'error.pageNotFound': 'Seite nicht gefunden',
		});

		expect(designSystemLocale.t('settings.users.invalidEmailError', { email: 'a@b' })).toBe(
			'a@b ist keine gültige E-Mail',
		);
		expect(designSystemLocale.t('error.pageNotFound')).toBe('Seite nicht gefunden');
	});

	it('shows the design-system text for a key that both catalogs have', () => {
		useCatalog({});

		expect(designSystemLocale.t('sticky.markdownHint')).toBe(
			designSystemLocale.getTexts()['sticky.markdownHint'],
		);
	});
});

describe('English design-system texts', () => {
	const PLACEHOLDER = /\{([0-9a-zA-Z_]+)\}/g;

	// The extract script gives these texts to translators, and vue-i18n compiles the translations.
	// Each text must give the same result with vue-i18n and with the design system.
	it.each(Object.entries(designSystemLocale.getTexts()))(
		'%s gives the same text with vue-i18n',
		(key, message) => {
			const i18n = createI18n({
				legacy: false,
				locale: 'en',
				messages: { en: { [`${DESIGN_SYSTEM_KEY_PREFIX}${key}`]: message } },
				warnHtmlMessage: false,
				missingWarn: false,
				fallbackWarn: false,
			});
			const names = [...message.matchAll(PLACEHOLDER)].map(([, name]) => name);
			const named = Object.fromEntries(names.map((name) => [name, `<${name}>`]));
			const isPlural = message.includes('|');

			for (const count of isPlural ? [1, 2] : [undefined]) {
				const expected = designSystemLocale.t(key, named, count);
				const prefixedKey = `${DESIGN_SYSTEM_KEY_PREFIX}${key}`;
				const actual =
					count === undefined
						? i18n.global.t(prefixedKey, named)
						: i18n.global.t(prefixedKey, named, count);

				expect(actual).toBe(expected);
			}
		},
	);
});
