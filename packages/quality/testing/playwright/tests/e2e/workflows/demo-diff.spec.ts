import { test, expect } from '../../../fixtures/base';
import type { TestRequirements } from '../../../Types';

const requirements: TestRequirements = {
	config: {
		settings: {
			previewMode: true,
		},
	},
};

// Simple workflow structures for testing
const oldWorkflow = {
	id: 'old-workflow-id',
	name: 'Test Workflow - Before',
	nodes: [
		{
			parameters: {},
			id: '1',
			name: 'Manual Trigger',
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [250, 300],
		},
		{
			parameters: {},
			id: '2',
			name: 'Set',
			type: 'n8n-nodes-base.set',
			typeVersion: 1,
			position: [450, 300],
		},
	],
	connections: {
		'Manual Trigger': {
			main: [
				[
					{
						node: 'Set',
						type: 'main',
						index: 0,
					},
				],
			],
		},
	},
};

const newWorkflow = {
	id: 'new-workflow-id',
	name: 'Test Workflow - After',
	nodes: [
		{
			parameters: {},
			id: '1',
			name: 'Manual Trigger',
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [250, 300],
		},
		{
			parameters: {
				options: {
					keepOnlySet: true,
				},
			},
			id: '2',
			name: 'Set',
			type: 'n8n-nodes-base.set',
			typeVersion: 1,
			position: [450, 300],
		},
		{
			parameters: {},
			id: '3',
			name: 'Code',
			type: 'n8n-nodes-base.code',
			typeVersion: 1,
			position: [650, 300],
		},
	],
	connections: {
		'Manual Trigger': {
			main: [
				[
					{
						node: 'Set',
						type: 'main',
						index: 0,
					},
				],
			],
		},
		Set: {
			main: [
				[
					{
						node: 'Code',
						type: 'main',
						index: 0,
					},
				],
			],
		},
	},
};

test.describe(
	'Workflow Diff Demo',
	{
		annotation: [{ type: 'owner', description: 'Core Application' }],
	},
	() => {
		test.beforeEach(async ({ setupRequirements }) => {
			await setupRequirements(requirements);
		});

		test('renders diff view when receiving workflow data via postMessage', async ({ n8n }) => {
			await n8n.demo.gotoDiff();

			// Verify the waiting state is initially shown
			await expect(n8n.demo.getWaitingMessage()).toBeVisible();

			// Send postMessage with workflow data
			await n8n.demo.openDiff({ oldWorkflow, newWorkflow });

			// Wait for the diff view to appear - the waiting message should disappear
			await expect(n8n.demo.getWaitingMessage()).toBeHidden();

			// The workflow name should appear in the header
			await expect(n8n.demo.getDiffHeading()).toBeVisible();

			// The Changes button should be visible (part of the diff view header)
			await expect(n8n.demo.getChangesButton()).toBeVisible();

			await test.step('renders diff view with only new workflow (creation scenario)', async () => {
				await n8n.demo.openDiff({ newWorkflow });
				await expect(n8n.demo.getDiffHeading('Test Workflow - After')).toBeVisible();
				await expect(n8n.demo.getWaitingMessage()).toBeHidden();
			});

			await test.step('renders diff view with only old workflow (deletion scenario)', async () => {
				await n8n.demo.openDiff({ oldWorkflow });
				await expect(n8n.demo.getDiffHeading('Test Workflow - Before')).toBeVisible();
				await expect(n8n.demo.getWaitingMessage()).toBeHidden();
			});
		});

		test('can override theme to dark', async ({ n8n }) => {
			await n8n.demo.gotoDiff({ theme: 'dark' });
			await expect(n8n.demo.getBody()).toHaveAttribute('data-theme', 'dark');
		});
	},
);
