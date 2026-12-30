import { test, expect } from '../../../../../fixtures/base';

const FIXTURE = 'Canvas-node-groups-fixture.json';
const TRIGGER = 'When clicking ‘Execute workflow’';
const DEFAULT_GROUP_TITLE = 'Group 1';
const SET_A_NODE_ID = 'b2e0f1a8-5b8f-4b2b-a0c2-9b3e2d2a0002';
const SET_B_NODE_ID = 'c3f1a2b8-6c9f-4c2c-b0d2-aa4f3e3b0003';
const AUTOSAVE_TIMEOUT = 5_000;
/** The distance from the nodes to the selection box. The box must not contain the group title bar. */
const SELECTION_MARGIN = 20;

test.describe(
	'Canvas node groups',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		let workflowId: string;

		test.beforeEach(async ({ n8n }) => {
			const importResult = await n8n.start.fromImportedWorkflow(FIXTURE);
			workflowId = importResult.workflowId;
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(4);
			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.waitForCanvasZoomSettled();
			await n8n.canvas.deselectAll();
		});

		test('creates, selects and removes a group', async ({ n8n }) => {
			await test.step('hides the toolbar for invalid selections', async () => {
				await n8n.canvas.nodeByName('Set A').click();
				await expect(n8n.canvas.nodeByName('Set A')).toHaveClass(/selected/);
				await expect(n8n.canvas.selectionToolbar.root()).toBeHidden();

				await n8n.canvas.deselectAll();
				await n8n.canvas.selectNodes([TRIGGER, 'Set A']);
				await expect(n8n.canvas.nodeByName(TRIGGER)).toHaveClass(/selected/);
				await expect(n8n.canvas.nodeByName('Set A')).toHaveClass(/selected/);
				// The toolbar still shows "Add to chat" for this selection while the Assistant is on.
				await expect(n8n.canvas.selectionToolbar.groupButton()).toBeHidden();
				await expect(n8n.canvas.selectionToolbar.extractSubWorkflowButton()).toBeHidden();
			});

			await test.step('shows the Group toolbar above a valid selection and creates an overlay on click', async () => {
				await n8n.canvas.deselectAll();
				await n8n.canvas.selectNodes(['Set A', 'Set B']);
				await expect(n8n.canvas.selectionToolbar.groupButton()).toBeVisible();
				await expect(n8n.canvas.selectionToolbar.extractSubWorkflowButton()).toBeVisible();
				await n8n.canvas.selectionToolbar.groupButton().click();

				await expect(n8n.canvas.getNodeGroups()).toHaveCount(1);
				await expect(n8n.canvas.getNodeGroupTitle(DEFAULT_GROUP_TITLE)).toBeVisible();
				await n8n.canvas.deselectAll();
			});

			await test.step('should keep a group selected when a selection box covers its nodes again', async () => {
				const first = await n8n.canvas.getNodeBoundingBox('Set A');
				const last = await n8n.canvas.getNodeBoundingBox('Set B');
				const from = {
					x: first.x - SELECTION_MARGIN,
					y: first.y + first.height + 2 * SELECTION_MARGIN,
				};
				const to = { x: last.x + last.width + SELECTION_MARGIN, y: first.y - SELECTION_MARGIN };

				// A group with all its nodes selected shows the selection as one element
				for (const attempt of ['first', 'second']) {
					await n8n.page.mouse.move(from.x, from.y);
					await n8n.page.mouse.down();
					await n8n.page.mouse.move(to.x, to.y, { steps: 10 });
					await n8n.page.mouse.up();

					await expect(
						n8n.canvas.getNodeGroupByTitle(DEFAULT_GROUP_TITLE),
						`${attempt} box`,
					).toHaveClass(/selected/);
				}
				await n8n.canvas.deselectAll();
			});

			await test.step('removes the overlay when the group ungroup button is clicked', async () => {
				await n8n.canvas.getNodeGroupHeader(DEFAULT_GROUP_TITLE).hover();
				await expect(n8n.canvas.groupUngroupButton(DEFAULT_GROUP_TITLE)).toBeVisible();
				await n8n.canvas.groupUngroupButton(DEFAULT_GROUP_TITLE).click();

				await expect(n8n.canvas.getNodeGroups()).toHaveCount(0);
				await expect(n8n.canvas.nodeByName('Set A')).toBeVisible();
				await expect(n8n.canvas.nodeByName('Set B')).toBeVisible();
				await expect(n8n.canvas.connectionBetweenNodes('Set A', 'Set B')).toHaveCount(1);
			});
		});

		test('resizes, moves and removes a group with its members', async ({ n8n }) => {
			const groupBox = async () => await n8n.canvas.getNodeGroupBoundingBox(DEFAULT_GROUP_TITLE);

			await n8n.canvas.selectNodes(['Set B', 'Set C']);
			await n8n.canvas.selectionToolbar.groupButton().click();
			await n8n.canvas.deselectAll();
			await expect(n8n.canvas.getNodeGroupByTitle(DEFAULT_GROUP_TITLE)).toBeVisible();

			await test.step('auto-extends the group when a new connection would otherwise invalidate it', async () => {
				const before = await groupBox();

				await n8n.canvas.connectNodesByDrag('Set A', 'Set C');

				await expect(
					n8n.notifications.getNotificationByTitle(`'${DEFAULT_GROUP_TITLE}' extended`),
				).toBeVisible();
				await expect(n8n.canvas.connectionBetweenNodes('Set A', 'Set C')).toHaveCount(1);
				await expect.poll(async () => (await groupBox()).width).toBeGreaterThan(before.width);
				await n8n.notifications.closeNotificationByText(`'${DEFAULT_GROUP_TITLE}' extended`);
			});

			await test.step('expands the group frame when a member node is dragged farther away', async () => {
				const before = await groupBox();

				await n8n.canvas.dragNodeToRelativePosition('Set C', 100, 0);

				await expect.poll(async () => (await groupBox()).width).toBeGreaterThan(before.width);
			});

			await test.step('drags the group when grabbing the title bar beside a short name', async () => {
				const before = await groupBox();

				// Grab the empty space to the right of the (short) name, not over the name input.
				await n8n.canvas.dragNodeGroupFromTitleBar(DEFAULT_GROUP_TITLE, 20, 80);

				await expect.poll(async () => (await groupBox()).x).toBeGreaterThan(before.x);
				await expect.poll(async () => (await groupBox()).y).toBeGreaterThan(before.y);
			});

			await test.step('keeps the group until its last member is deleted', async () => {
				await n8n.canvas.clickZoomToFitButton();
				await n8n.canvas.waitForCanvasZoomSettled();
				// The drag selects all members of the group
				await n8n.canvas.deselectAll();

				await n8n.canvas.deleteNodeFromContextMenu('Set C');
				await n8n.canvas.deleteNodeFromContextMenu('Set B');
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(2);
				await expect(n8n.canvas.getNodeGroups()).toHaveCount(1);
				await expect(n8n.canvas.getNodeGroupTitle(DEFAULT_GROUP_TITLE)).toBeVisible();

				await n8n.canvas.deleteNodeFromContextMenu('Set A');
				await expect(n8n.canvas.getNodeGroups()).toHaveCount(0);
			});
		});

		test('persists groups after autosave and reload', async ({ n8n }) => {
			await n8n.canvas.selectNodes(['Set A', 'Set B']);

			const saveResponsePromise = n8n.canvas.waitForSaveWorkflowCompleted({
				timeout: AUTOSAVE_TIMEOUT,
			});
			await n8n.canvas.selectionToolbar.groupButton().click();
			await expect(n8n.canvas.getNodeGroups()).toHaveCount(1);

			await saveResponsePromise;

			const persisted = await n8n.api.workflows.getWorkflow(workflowId);
			expect(persisted.nodeGroups).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						name: DEFAULT_GROUP_TITLE,
						nodeIds: [SET_A_NODE_ID, SET_B_NODE_ID],
					}),
				]),
			);

			await n8n.page.reload();
			// Creating a group persists its expand state, so it reloads expanded with all nodes visible.
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(4);
			await expect(n8n.canvas.getNodeGroups()).toHaveCount(1);
			await expect(n8n.canvas.getNodeGroupTitle(DEFAULT_GROUP_TITLE)).toBeVisible();
			await expect(n8n.canvas.getNodeGroupFrame(DEFAULT_GROUP_TITLE)).toBeVisible();
		});
	},
);
