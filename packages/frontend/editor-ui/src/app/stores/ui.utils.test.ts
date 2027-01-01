import { LOCAL_STORAGE_THEME } from '@/app/constants';

import { applyThemeToBody, getThemeOverride } from './ui.utils';

describe('ui.utils', () => {
	afterEach(() => {
		window.history.replaceState({}, '', '/');
		localStorage.clear();
		document.body.removeAttribute('data-theme');
	});

	describe('getThemeOverride', () => {
		it.each(['dark', 'light'])(
			'takes the %s theme from the URL before the stored theme',
			(theme) => {
				localStorage.setItem(LOCAL_STORAGE_THEME, theme === 'dark' ? 'light' : 'dark');
				window.history.replaceState({}, '', `/workflows/demo?theme=${theme}`);

				expect(getThemeOverride()).toBe(theme);
			},
		);

		it('ignores a theme that is not valid', () => {
			window.history.replaceState({}, '', '/workflows/demo?theme=blue');

			expect(getThemeOverride()).toBeNull();
		});
	});

	describe('applyThemeToBody', () => {
		it.each(['dark', 'light'] as const)('sets the %s theme on the body', (theme) => {
			applyThemeToBody(theme);

			expect(document.body).toHaveAttribute('data-theme', theme);
		});

		it('removes the theme for the system option', () => {
			applyThemeToBody('dark');
			applyThemeToBody('system');

			expect(document.body).not.toHaveAttribute('data-theme');
		});
	});
});
