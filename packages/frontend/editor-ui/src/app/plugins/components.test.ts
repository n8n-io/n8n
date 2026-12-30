import { createApp } from 'vue';
import { locale as designSystemLocale } from '@n8n/design-system';
import { i18nInstance, setLanguage } from '@n8n/i18n';
import { GlobalComponentsPlugin } from '@/app/plugins/components';

describe('GlobalComponentsPlugin', () => {
	afterEach(() => {
		i18nInstance.global.setLocaleMessage('de', {});
		setLanguage('en');
	});

	it('translates the design-system texts with the editor catalog', () => {
		createApp({}).use(GlobalComponentsPlugin);
		i18nInstance.global.setLocaleMessage('de', { 'designSystem.generic.cancel': 'Abbrechen' });
		setLanguage('de');

		expect(designSystemLocale.t('generic.cancel')).toBe('Abbrechen');
	});
});
