import { test, expect } from '../../../../fixtures/base';

test.describe(
	'Personal Settings',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		test('should save valid names and refuse a malicious name', async ({ n8n }) => {
			await n8n.settingsPersonal.goto();

			await test.step('should allow to change first and last name', async () => {
				// Each field saves on its own. The confirmation closes itself and has no close button,
				// so check each save's response and the confirmation once at the end.
				for (const [firstName, lastName] of [
					['Robert', 'Downey Jr.'],
					['Милорад', 'Филиповић'],
				]) {
					expect((await n8n.settingsPersonal.saveFirstName(firstName)).ok()).toBe(true);
					expect((await n8n.settingsPersonal.saveLastName(lastName)).ok()).toBe(true);
				}
				await n8n.notifications.waitForNotification('Personal details updated');
			});

			// All refused names are in user-update-request.dto.test.ts
			await test.step('should not allow malicious values for personal data', async () => {
				const name = '<script>alert("Hello")</script>';

				expect((await n8n.settingsPersonal.saveFirstName(name)).ok()).toBe(false);
				await n8n.notifications.waitForNotificationAndClose('Problem updating your details');

				expect((await n8n.settingsPersonal.saveLastName(name)).ok()).toBe(false);
				await n8n.notifications.waitForNotificationAndClose('Problem updating your details');
			});
		});
	},
);
