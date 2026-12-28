import { i18nInstance, setLanguage } from '@n8n/i18n';
import { createComponentRenderer } from '@/__tests__/render';
import GoogleAuthButton from './GoogleAuthButton.vue';

const renderComponent = createComponentRenderer(GoogleAuthButton);

describe('GoogleAuthButton', () => {
	afterEach(() => {
		setLanguage('en');
		i18nInstance.global.setLocaleMessage('de', {});
	});

	// IAM-2221
	it('uses the selected language for the sign-in button’s accessible name', () => {
		i18nInstance.global.setLocaleMessage('de', {
			'credentialEdit.oAuthButton.signInWithGoogle': 'Mit Google anmelden',
		});
		setLanguage('de');

		const { getByRole } = renderComponent();

		expect(getByRole('button')).toHaveAccessibleName('Mit Google anmelden');
	});
});
