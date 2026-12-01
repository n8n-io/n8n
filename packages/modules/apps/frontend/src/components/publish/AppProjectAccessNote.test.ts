import { createComponentRenderer } from '@n8n/frontend-test-utils';

import AppProjectAccessNote from './AppProjectAccessNote.vue';

const renderComponent = createComponentRenderer(AppProjectAccessNote);

describe('AppProjectAccessNote', () => {
	it('says that project members can open an app that signs in with n8n', () => {
		const { getByTestId } = renderComponent({ props: { auth: { provider: 'n8n' } } });

		expect(getByTestId('app-project-access-note')).toHaveTextContent(
			'Project members who can view apps can open this app',
		);
	});

	it.each([
		{ displayName: 'Google', expected: 'Google' },
		{ displayName: undefined, expected: 'accounts.google.com' },
	])('names the external provider $expected', ({ displayName, expected }) => {
		const { getByTestId } = renderComponent({
			props: {
				auth: {
					provider: 'oidc',
					issuer: 'https://accounts.google.com',
					clientId: 'client',
					displayName,
					allowedEmailDomains: [],
					previewWithN8n: true,
					hasClientSecret: true,
				},
			},
		});

		expect(getByTestId('app-project-access-note')).toHaveTextContent(
			`Anyone who signs in with ${expected} can open this app.`,
		);
	});
});
