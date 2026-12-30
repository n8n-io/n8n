import { INSTANCE_OWNER_CREDENTIALS } from '../../../../config/test-users';
import { test, expect } from '../../../../fixtures/base';

test.describe(
	'Users Settings',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		test('should prevent non-owners to access UM settings', async ({ n8n }) => {
			// This creates a new user in the same context, so the cookies are refreshed and owner is no longer logged in
			await n8n.api.users.create();
			await n8n.navigate.toUsers();
			await expect.poll(() => n8n.page.url()).not.toContain('/settings/users');
		});

		test('should allow instance owner to access UM settings', async ({ n8n }) => {
			await n8n.navigate.toUsers();
			expect(n8n.page.url()).toContain('/settings/users');
		});

		test('should be able to change user role to Admin and back', async ({ n8n, api }) => {
			const user = await api.users.create();
			await n8n.navigate.toUsers();
			await n8n.settingsUsers.search(user.email);
			await n8n.settingsUsers.selectAccountType(user.email, 'Admin');
			await expect(n8n.settingsUsers.getAccountType(user.email)).toHaveText('Admin');
			await n8n.settingsUsers.selectAccountType(user.email, 'Member');
			await expect(n8n.settingsUsers.getAccountType(user.email)).toHaveText('Member');
		});

		test('should delete users and delete or transfer their data', async ({ n8n, api }) => {
			const userToDelete = await api.publicApi.createUser();
			const userToTransfer = await api.publicApi.createUser();
			await n8n.navigate.toUsers();

			await test.step('should delete user and their data', async () => {
				await n8n.settingsUsers.search(userToDelete.email);
				await expect(n8n.settingsUsers.getRow(userToDelete.email)).toBeVisible();

				await n8n.settingsUsers.clickDeleteUser(userToDelete.email);
				await n8n.settingsUsers.deleteData();
				await n8n.notifications.waitForNotificationAndClose('User deleted');
				await expect(n8n.settingsUsers.getRow(userToDelete.email)).toBeHidden();
			});

			await test.step('should delete user and transfer their data', async () => {
				await n8n.settingsUsers.search(userToTransfer.email);
				await expect(n8n.settingsUsers.getRow(userToTransfer.email)).toBeVisible();

				await n8n.settingsUsers.clickDeleteUser(userToTransfer.email);
				await n8n.settingsUsers.transferData(INSTANCE_OWNER_CREDENTIALS.email);
				await expect(
					n8n.notifications.getNotificationByTitleOrContent('User deleted'),
				).toBeVisible();
				await expect(n8n.settingsUsers.getRow(userToTransfer.email)).toBeHidden();
			});
		});
	},
);
