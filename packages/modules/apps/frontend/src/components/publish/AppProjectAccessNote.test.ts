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

	it('names the identity provider', () => {
		const { getByTestId } = renderComponent({
			props: {
				auth: {
					provider: 'identityProvider',
					identityProvider: { id: 'provider-1', name: 'Google', type: 'oidc' },
					allowedEmailDomains: [],
					previewWithN8n: true,
				},
			},
		});

		expect(getByTestId('app-project-access-note')).toHaveTextContent(
			'Anyone who signs in with Google can open this app.',
		);
	});
});
