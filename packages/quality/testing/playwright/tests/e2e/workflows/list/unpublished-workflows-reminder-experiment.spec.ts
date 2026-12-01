import { nanoid } from 'nanoid';

import { test, expect } from '../../../../fixtures/base';
import basePlanData from '../../../../fixtures/plan-data-trial.json';
import type { n8nPage } from '../../../../pages/n8nPage';
import type { ApiHelpers } from '../../../../services/api-helper';
import type { TestRequirements } from '../../../../Types';

// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
const EXPERIMENT = '160_unpublished_workflows_reminder';
type Variant = 'control' | 'variant';

const TRIGGER_NAME = 'Schedule Trigger';
/** Longer than the 30 idle minutes that start a later session. */
const IDLE_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// The endpoint answers only users with a server-side flag variant. The local override
// in each test picks the variant that the editor uses.
test.use({
	capability: {
		env: { N8N_FEATURE_FLAG_OVERRIDES: JSON.stringify({ [EXPERIMENT]: 'control' }) },
	},
});

/**
 * The reminder is for the owner of a Cloud trial. By default the stored last activity is older
 * than the idle time, so each page load is the first activity of a later session.
 */
function laterSessionRequirements(
	ownerId: string,
	variant: Variant,
	idleMs = IDLE_MS,
): TestRequirements {
	return {
		storage: {
			N8N_EXPERIMENT_OVERRIDES: JSON.stringify({ [EXPERIMENT]: variant }),
			N8N_UNPUBLISHED_WORKFLOWS_REMINDER_LAST_ACTIVE: `${ownerId}:${Date.now() - idleMs}`,
		},
		config: {
			settings: {
				deployment: { type: 'cloud' },
				n8nMetadata: { userId: '1' },
				banners: { dismissed: ['V1'] },
			},
		},
		intercepts: {
			'cloud-plan': {
				url: '**/rest/admin/cloud-plan',
				response: { ...basePlanData, expirationDate: new Date(Date.now() + 5 * DAY_MS).toJSON() },
			},
			'cloud-user': {
				url: '**/rest/cloud/proxy/user/me',
				response: {},
			},
		},
	};
}

async function startLaterSession(
	api: ApiHelpers,
	setupRequirements: (requirements: TestRequirements) => Promise<void>,
	variant: Variant,
	idleMs?: number,
) {
	const owner = await api.signin('owner');
	const requirements = laterSessionRequirements(owner.id, variant, idleMs);
	await setupRequirements(requirements);
	return { ownerId: owner.id, requirements };
}

/** A workflow with a Schedule trigger. With `outcome`, a full manual run finishes first. */
async function createScheduledWorkflow(api: ApiHelpers, outcome?: 'success' | 'error') {
	const lastNode =
		outcome === 'error'
			? {
					id: nanoid(),
					name: 'Stop and Error',
					type: 'n8n-nodes-base.stopAndError',
					typeVersion: 1,
					position: [220, 0] as [number, number],
					parameters: { errorMessage: 'Planned failure' },
				}
			: {
					id: nanoid(),
					name: 'No Operation',
					type: 'n8n-nodes-base.noOp',
					typeVersion: 1,
					position: [220, 0] as [number, number],
					parameters: {},
				};

	const workflow: { id: string; name: string } = await api.workflows.createWorkflow({
		name: `Unpublished workflows reminder ${nanoid()}`,
		nodes: [
			{
				id: nanoid(),
				name: TRIGGER_NAME,
				type: 'n8n-nodes-base.scheduleTrigger',
				typeVersion: 1.2,
				position: [0, 0],
				parameters: { rule: { interval: [{}] } },
			},
			lastNode,
		],
		connections: {
			[TRIGGER_NAME]: { main: [[{ node: lastNode.name, type: 'main', index: 0 }]] },
		},
	});

	if (outcome) {
		const { executionId } = await api.workflows.runManually(workflow.id, TRIGGER_NAME);
		const execution = await api.workflows.waitForExecutionById(executionId, 30_000);
		expect(execution.status).toBe(outcome);
	}
	return workflow;
}

/** Loads the workflows list and returns the workflow ids of the eligibility check. */
async function openWorkflowsAndCheck(n8n: n8nPage): Promise<string[]> {
	const check = n8n.unpublishedWorkflowsReminderModal.waitForEligibilityCheck();
	await n8n.navigate.toWorkflows();
	const response = await check;
	const body = (await response.json()) as { data: { workflows: Array<{ id: string }> } };
	return body.data.workflows.map((workflow) => workflow.id);
}

test.describe(
	'Unpublished workflows reminder experiment @db:reset',
	{
		annotation: [{ type: 'owner', description: 'Cloud Growth' }],
	},
	() => {
		test('ready workflow opens on the canvas with the publish modal', async ({
			n8n,
			api,
			setupRequirements,
		}) => {
			await startLaterSession(api, setupRequirements, 'variant');
			const workflow = await createScheduledWorkflow(api, 'success');

			await openWorkflowsAndCheck(n8n);

			const row = n8n.unpublishedWorkflowsReminderModal.getRow(workflow.name);
			await expect(row).toBeVisible();
			await expect(row).toContainText('ready to go live');

			await n8n.unpublishedWorkflowsReminderModal.getRowAction(workflow.name).click();

			await expect(n8n.page).toHaveURL(new RegExp(`/workflow/${workflow.id}`));
			// The publish button lives in the publish modal, so this checks that the modal opened.
			await expect(n8n.canvas.getPublishButton()).toBeVisible({ timeout: 15_000 });
		});

		test('ready workflow opens the publish modal from the canvas of another workflow', async ({
			n8n,
			api,
			setupRequirements,
		}) => {
			await startLaterSession(api, setupRequirements, 'variant');
			const ready = await createScheduledWorkflow(api, 'success');
			const other = await createScheduledWorkflow(api);

			// The canvas stays mounted and only the workflow in the route changes.
			const check = n8n.unpublishedWorkflowsReminderModal.waitForEligibilityCheck();
			await n8n.navigate.toWorkflow(other.id);
			await check;
			await n8n.unpublishedWorkflowsReminderModal.getRowAction(ready.name).click();

			await expect(n8n.page).toHaveURL(new RegExp(`/workflow/${ready.id}`));
			await expect(n8n.canvas.getPublishButton()).toBeVisible({ timeout: 15_000 });
			await expect(
				n8n.notifications.getNotificationByTitleOrContent('Problem saving workflow'),
			).toHaveCount(0);
		});

		test('modal opens on the first key press after 30 idle minutes in an open tab', async ({
			n8n,
			api,
			setupRequirements,
		}) => {
			// Active a moment ago, so the page load is not a later session.
			await n8n.page.clock.install();
			await startLaterSession(api, setupRequirements, 'variant', 0);
			const workflow = await createScheduledWorkflow(api, 'success');

			await n8n.navigate.toWorkflows();
			await expect(n8n.workflows.cards.getWorkflow(workflow.name)).toBeVisible();
			await expect(n8n.unpublishedWorkflowsReminderModal.container).toBeHidden();

			// The tab stays open while the user is away.
			await n8n.page.clock.fastForward('31:00');
			const check = n8n.unpublishedWorkflowsReminderModal.waitForEligibilityCheck();
			await n8n.page.keyboard.press('Shift');
			await check;

			await expect(n8n.unpublishedWorkflowsReminderModal.getRow(workflow.name)).toBeVisible();
		});

		test('modal shows at most once every 3 days', async ({ n8n, api, setupRequirements }) => {
			await startLaterSession(api, setupRequirements, 'variant');
			const workflow = await createScheduledWorkflow(api, 'success');

			// The reload below must see the stored day, so the test waits for the save.
			const shownSave = n8n.unpublishedWorkflowsReminderModal.waitForShownSave();
			await openWorkflowsAndCheck(n8n);
			await expect(n8n.unpublishedWorkflowsReminderModal.getRow(workflow.name)).toBeVisible();
			await shownSave;
			await n8n.unpublishedWorkflowsReminderModal.close();

			// A later session 2 days later does not check again: the day in the user settings blocks it.
			// The browser clock moves forward, so the next check sends the new day to the server.
			let checks = 0;
			n8n.page.on('request', (request) => {
				if (request.url().includes('/unpublished-workflows-reminder/workflows')) checks++;
			});
			await n8n.page.clock.setFixedTime(Date.now() + 2 * DAY_MS);
			await n8n.page.reload();
			await expect(n8n.workflows.cards.getWorkflow(workflow.name)).toBeVisible();
			await expect(n8n.unpublishedWorkflowsReminderModal.container).toBeHidden();
			expect(checks).toBe(0);

			// A later session 3 days later shows the modal again.
			await n8n.page.clock.setFixedTime(Date.now() + 3 * DAY_MS);
			await openWorkflowsAndCheck(n8n);
			await expect(n8n.unpublishedWorkflowsReminderModal.getRow(workflow.name)).toBeVisible();
		});
	},
);
// EOF Experiment cleanup
