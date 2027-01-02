import { afterEach } from 'vitest';
import { i18nInstance, setLanguage } from '@n8n/i18n';
import { createComponentRenderer } from '@/__tests__/render';
import ExperimentalEmbeddedNdvActions from './ExperimentalEmbeddedNdvActions.vue';

const renderComponent = createComponentRenderer(ExperimentalEmbeddedNdvActions);

describe('ExperimentalEmbeddedNdvActions', () => {
	afterEach(() => {
		setLanguage('en');
	});

	it('uses the selected language for the action buttons accessible names', () => {
		i18nInstance.global.setLocaleMessage('de', {
			...i18nInstance.global.getLocaleMessage('en'),
			'ndv.embeddedActions.openNdv': 'NDV öffnen...',
			'ndv.embeddedActions.toggleExpand': 'Größe umschalten',
		});
		setLanguage('de');

		const { getByRole } = renderComponent({ props: { isExpanded: false } });

		expect(getByRole('button', { name: 'NDV öffnen...' })).toBeInTheDocument();
		expect(getByRole('button', { name: 'Größe umschalten' })).toBeInTheDocument();
	});
});
