import { test, expect } from '../../../fixtures/base';

test.describe(
	'Global credentials',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		test.describe.configure({ mode: 'serial' });

		test.beforeAll(async ({ api }) => {
			await api.enableFeature('sharing');
		});

		test('owner should create HTTP header credential and set to global', async ({ n8n }) => {
			await n8n.api.signin('owner');

			// Navigate to credentials page
			await n8n.navigate.toCredentials();

			// Create new credential
			await n8n.credentials.addResource.credential();
			await n8n.credentials.selectCredentialType('Header Auth');

			// Fill in credential fields
			await n8n.credentials.credentialModal.fillField('name', 'Authorization');
			await n8n.credentials.credentialModal.fillField('value', 'Bearer test-token-123');

			// Set credential name
			await n8n.credentials.credentialModal.getCredentialName().click();
			await n8n.credentials.credentialModal.getNameInput().fill('Global HTTP Header Cred');

			// Switch to Sharing tab
			await n8n.credentials.credentialModal.changeTab('Sharing');

			// Share with all users (set to global)
			await n8n.credentials.credentialModal.addUserToSharing('All users');

			// Save the credential with sharing
			await n8n.credentials.credentialModal.save();
			await n8n.credentials.credentialModal.close();

			// Verify credential appears in list with global badge
			await expect(n8n.credentials.cards.getCredential('Global HTTP Header Cred')).toBeVisible();
			await expect(
				n8n.credentials.cards.getCredentialGlobalBadge('Global HTTP Header Cred'),
			).toBeVisible();
		});

		test('member should see global credential in credentials view', async ({ n8n }) => {
			await n8n.api.signin('member', 0);

			// Navigate to credentials page
			await n8n.navigate.toCredentials();

			// Verify global credential is visible to member
			await expect(n8n.credentials.cards.getCredential('Global HTTP Header Cred')).toBeVisible();

			// Verify global badge is displayed
			await expect(
				n8n.credentials.cards.getCredentialGlobalBadge('Global HTTP Header Cred'),
			).toBeVisible();
		});

		test('member should execute workflow with HTTP node using global credential', async ({
			n8n,
			internalUrl,
		}) => {
			await n8n.api.signin('member', 0);

			// n8n calls this URL, not the browser, so it must resolve from inside the
			// stack - under container projects the request leaves a worker container.
			const workflow = await n8n.api.workflows.createWorkflow({
				name: 'Test Global Credential Workflow',
				nodes: [
					{
						id: 'manual-trigger',
						name: 'Manual Trigger',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
					{
						id: 'http-request',
						name: 'HTTP Request',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.2,
						position: [220, 0],
						parameters: {
							url: `${internalUrl}/rest/settings`,
							authentication: 'genericCredentialType',
							genericAuthType: 'httpHeaderAuth',
							options: {},
						},
					},
				],
				connections: {
					'Manual Trigger': { main: [[{ node: 'HTTP Request', type: 'main', index: 0 }]] },
				},
			});
			await n8n.start.fromExistingWorkflow(workflow.id);
			await n8n.canvas.openNode('HTTP Request');

			// Verify global credential is available in the credential select
			const credentialSelect = n8n.ndv.getCredentialSelect();
			await credentialSelect.click();

			// Check that global credential appears in dropdown
			await expect(
				n8n.credentials.credentialModal.getVisibleDropdownOption('Global HTTP Header Cred'),
			).toBeVisible();

			// Select the global credential
			await n8n.credentials.credentialModal
				.getVisibleDropdownOption('Global HTTP Header Cred')
				.click();

			// Verify credential is selected
			await expect(credentialSelect).toHaveValue('Global HTTP Header Cred');

			// Close NDV
			await n8n.ndv.clickBackToCanvasButton();

			await n8n.workflowComposer.executeWorkflowAndWaitForNotification(
				'Workflow executed successfully',
			);
		});

		test('owner should be able to remove global sharing', async ({ n8n }) => {
			await n8n.api.signin('owner');

			// Navigate to credentials page
			await n8n.navigate.toCredentials();

			// Open the global credential
			await n8n.credentials.cards.getCredential('Global HTTP Header Cred').click();

			// Switch to Sharing tab
			await n8n.credentials.credentialModal.changeTab('Sharing');

			// Verify "All users" is in the sharing list
			await expect(n8n.credentials.credentialModal.getSharingListItem('All users')).toBeVisible();

			// Remove global sharing by clicking the remove button
			await n8n.credentials.credentialModal.removeUserFromSharing('All users');

			// Save the changes
			await n8n.credentials.credentialModal.save();
			await n8n.credentials.credentialModal.close();

			// Verify global badge is no longer visible
			await expect(
				n8n.credentials.cards.getCredentialGlobalBadge('Global HTTP Header Cred'),
			).toBeHidden();
		});

		test('member should not see credential after global sharing removed', async ({ n8n }) => {
			await n8n.api.signin('member', 0);

			// Navigate to credentials page
			await n8n.navigate.toCredentials();

			// Verify credential is no longer visible to member
			await expect(n8n.credentials.cards.getCredential('Global HTTP Header Cred')).toBeHidden();
		});
	},
);
