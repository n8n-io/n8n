import { afterEach } from 'vitest';
import { i18nInstance, setLanguage } from '@n8n/i18n';
import { createComponentRenderer } from '@/__tests__/render';
import GoogleAuthButton from './GoogleAuthButton.vue';

const renderComponent = createComponentRenderer(GoogleAuthButton);

describe('GoogleAuthButton', () => {
	afterEach(() => {
		setLanguage('en');
	});

	it('uses the English label in the default locale', () => {
		const { getByRole } = renderComponent();

		const button = getByRole('button', { name: 'Sign in with Google' });
		expect(button).toBeInTheDocument();
		expect(button).toHaveTextContent('Sign in with Google');
	});

	it('uses the selected language for the button accessible name', () => {
		i18nInstance.global.setLocaleMessage('de', {
			...i18nInstance.global.getLocaleMessage('en'),
			'credentialEdit.oAuthButton.signInWithGoogle': 'Mit Google anmelden',
		});
		setLanguage('de');

		const { getByRole } = renderComponent();

		const button = getByRole('button', { name: 'Mit Google anmelden' });
		expect(button).toBeInTheDocument();
		expect(button).toHaveTextContent('Mit Google anmelden');
	});
});
