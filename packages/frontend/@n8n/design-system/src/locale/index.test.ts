import type { N8nLocaleTranslateFn } from '../types';

// The handler is module state, so each test loads a fresh copy of the module.
async function loadLocale() {
	vi.resetModules();
	return await import('./index');
}

describe('locale', () => {
	describe('t()', () => {
		it('shows the English text when no handler is set', async () => {
			const { t } = await loadLocale();

			expect(t('generic.cancel')).toBe('Cancel');
		});

		it('shows an empty text for a key that the catalog does not have', async () => {
			const { t } = await loadLocale();

			expect(t('does.not.exist')).toBe('');
		});

		it('replaces named and numbered placeholders', async () => {
			const { t } = await loadLocale();

			expect(t('tags.showMore', { count: 3 })).toBe('+3 more');
			expect(t('formInput.validator.minCharactersRequired', { minimum: 8 })).toBe(
				'Must be at least 8 characters',
			);
		});

		it('selects the plural form for the count', async () => {
			const { t } = await loadLocale();
			const key = 'formInput.validator.numbersRequired';

			expect(t(key, { minimum: 1 }, 1)).toBe('Must have at least 1 number');
			expect(t(key, { minimum: 2 }, 2)).toBe('Must have at least 2 numbers');
			expect(t(key, { minimum: 0 }, 0)).toBe('Must have at least 0 numbers');
		});

		it('sets the count placeholder of a plural message when the options do not set it', async () => {
			const { t, getTexts } = await loadLocale();
			// The design-system catalog has no `{n}` message, so the test uses a key with `{count}`.
			expect(getTexts()['tags.showMore']).toBe('+{count} more');

			expect(t('tags.showMore', undefined, 4)).toBe('+4 more');
		});

		it('selects the zero, one and many forms of a message with three forms', async () => {
			const { t, i18n } = await loadLocale();
			// The handler returns the path, so `t` formats the English text of `lang`.
			i18n((path) => path);
			const lang = (await import('./lang/en')).default;
			lang['test.files'] = 'No files | One file | {count} files';

			try {
				expect(t('test.files', undefined, 0)).toBe('No files');
				expect(t('test.files', undefined, 1)).toBe('One file');
				expect(t('test.files', undefined, 5)).toBe('5 files');
			} finally {
				delete lang['test.files'];
			}
		});

		it('replaces numbered placeholders of a plural message', async () => {
			const { t, i18n } = await loadLocale();
			i18n((path) => path);
			const lang = (await import('./lang/en')).default;
			lang['test.numbered'] = '{0} item | {0} items';

			try {
				expect(t('test.numbered', ['1'], 1)).toBe('1 item');
				expect(t('test.numbered', ['3'], 3)).toBe('3 items');
			} finally {
				delete lang['test.numbered'];
			}
		});

		it('shows the text of the handler', async () => {
			const { t, i18n } = await loadLocale();
			const handler = vi.fn<N8nLocaleTranslateFn>(() => 'Abbrechen');
			i18n(handler);

			expect(t('generic.cancel', { a: 1 }, 2)).toBe('Abbrechen');
			expect(handler).toHaveBeenCalledWith('generic.cancel', { a: 1 }, 2);
		});

		it('shows the English text when the handler returns the path', async () => {
			const { t, i18n } = await loadLocale();
			i18n((path) => path);

			expect(t('generic.cancel')).toBe('Cancel');
		});
	});

	describe('catalog', () => {
		it('has only text templates', async () => {
			const { getTexts } = await loadLocale();

			for (const [key, value] of Object.entries(getTexts())) {
				expect(typeof value, key).toBe('string');
			}
		});

		it('tells which keys it has', async () => {
			const { hasText } = await loadLocale();

			expect(hasText('generic.cancel')).toBe(true);
			expect(hasText('does.not.exist')).toBe(false);
		});
	});
});
