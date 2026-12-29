import { test, expect } from '../../../fixtures/base';

test.use({ capability: 'lightweight-integrations' });

test(
	'Password reset email is delivered',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	async ({ api, services }) => {
		const ownerEmail = 'nathan@n8n.io';
		const res = await api.users.forgotPassword(ownerEmail);
		expect(res.ok()).toBeTruthy();

		const msg = await services.mailpit.waitForMessage({
			to: ownerEmail,
			subject: /password reset/i,
		});
		expect(msg).toBeTruthy();
	},
);
