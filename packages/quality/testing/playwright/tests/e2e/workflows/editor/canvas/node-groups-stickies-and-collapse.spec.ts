import { test, expect } from '../../../../../fixtures/base';

const PERSISTED_FIXTURE = 'Canvas-node-groups-persisted-fixture.json';
const STICKY_FIXTURE = 'Canvas-node-groups-sticky-fixture.json';
const DEFAULT_GROUP_TITLE = 'Group 1';
const PERSISTED_GROUP_TITLE = 'Persisted group';
const STICKY_FIXTURE_SET_A_ID = 'a1b2c3d4-0000-4000-8000-000000000002';
const STICKY_FIXTURE_SET_B_ID = 'a1b2c3d4-0000-4000-8000-000000000003';
const STICKY_FIXTURE_STICKY_ID = 'a1b2c3d4-0000-4000-8000-000000000004';

// PERSISTED_FIXTURE has 4 workflow nodes but one group containing 2 of them.
// Groups load collapsed by default, so only 2 canvas nodes render (trigger + Set C).
const VISIBLE_NODES_AFTER_COLLAPSED_LOAD = 2;

test.describe(
	'Canvas node groups with sticky notes',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test('keeps a sticky in its group', async ({ n8n }) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow(STICKY_FIXTURE);
			await expect(n8n.canvas.getCanvasNodes()).toHaveCount(3);
			await expect(n8n.canvas.sticky.getStickies()).toHaveCount(2);
			await n8n.canvas.clickZoomToFitButton();
			await n8n.canvas.waitForCanvasZoomSettled();
			await n8n.canvas.deselectAll();

			const groupNote = n8n.canvas.sticky.getStickyByContent('Group note');
			const noteBox = async () => await n8n.canvas.sticky.getStickyBoundingBox('Group note');
			const expectSavedGroup = async (nodeIds: string[]) => {
				await expect
					.poll(async () => (await n8n.api.workflows.getWorkflow(workflowId)).nodeGroups)
					.toEqual([expect.objectContaining({ name: DEFAULT_GROUP_TITLE, nodeIds })]);
			};

			await test.step('does not offer the Group action for sticky-only selections', async () => {
				await groupNote.click();
				await n8n.canvas.sticky
					.getStickyByContent('Far note')
					.click({ modifiers: ['ControlOrMeta'] });
				await expect(n8n.canvas.sticky.getSelectedStickies()).toHaveCount(2);
				await expect(n8n.canvas.selectionToolbar.root()).toBeHidden();
				await n8n.canvas.deselectAll();
			});

			await test.step('persists the sticky as a group member', async () => {
				await n8n.canvas.selectNodes(['Set A', 'Set B']);
				await groupNote.click({ modifiers: ['ControlOrMeta'] });
				await n8n.canvas.selectionToolbar.groupButton().click();
				await expect(n8n.canvas.getNodeGroups()).toHaveCount(1);
				await n8n.canvas.deselectAll();

				await expectSavedGroup([
					STICKY_FIXTURE_SET_A_ID,
					STICKY_FIXTURE_SET_B_ID,
					STICKY_FIXTURE_STICKY_ID,
				]);
			});

			await test.step('sizes the frame of the group around the sticky', async () => {
				const frame = await n8n.canvas.getNodeGroupFrameBoundingBox(DEFAULT_GROUP_TITLE);
				const sticky = await noteBox();

				expect(frame.x).toBeLessThanOrEqual(sticky.x);
				expect(frame.y).toBeLessThanOrEqual(sticky.y);
				expect(frame.x + frame.width).toBeGreaterThanOrEqual(sticky.x + sticky.width);
				expect(frame.y + frame.height).toBeGreaterThanOrEqual(sticky.y + sticky.height);
			});

			await test.step('hides the sticky while the group is collapsed and restores it on expand', async () => {
				await n8n.canvas.toggleNodeGroup(DEFAULT_GROUP_TITLE);
				await expect(groupNote).toBeHidden();
				await expect(n8n.canvas.getNodeGroupFrame(DEFAULT_GROUP_TITLE)).toBeHidden();
				// The free sticky is unaffected by the collapse.
				await expect(n8n.canvas.sticky.getStickyByContent('Far note')).toBeVisible();

				await n8n.canvas.toggleNodeGroup(DEFAULT_GROUP_TITLE);
				await expect(groupNote).toBeVisible();
			});

			await test.step('moves the sticky along when the group is dragged by its title bar', async () => {
				const before = await noteBox();

				await n8n.canvas.dragNodeGroupFromTitleBar(DEFAULT_GROUP_TITLE, 60, 40);

				await expect.poll(async () => (await noteBox()).x).toBeGreaterThan(before.x);
				await expect.poll(async () => (await noteBox()).y).toBeGreaterThan(before.y);
			});

			await test.step('keeps a sticky-only group and saves it when the last connectable member is deleted', async () => {
				// Groups with only sticky members stay: the backend accepts them as data.
				// The drag selects all members of the group
				await n8n.canvas.deselectAll();
				await n8n.canvas.deleteNodeFromContextMenu('Set A');
				await n8n.canvas.deleteNodeFromContextMenu('Set B');
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(1);

				await expectSavedGroup([STICKY_FIXTURE_STICKY_ID]);
				await expect(n8n.canvas.getNodeGroups()).toHaveCount(1);
				await expect(n8n.canvas.getNodeGroupTitle(DEFAULT_GROUP_TITLE)).toBeVisible();
				await expect(groupNote).toBeVisible();
			});
		});
	},
);

test.describe(
	'Canvas node groups — collapse / expand',
	{ annotation: [{ type: 'owner', description: 'Knowledge' }] },
	() => {
		test('loads a group collapsed and keeps it expanded after a reload', async ({ n8n }) => {
			const { workflowId } = await n8n.start.fromImportedWorkflow(PERSISTED_FIXTURE);
			const frame = n8n.canvas.getNodeGroupFrame(PERSISTED_GROUP_TITLE);
			const toggle = n8n.canvas.groupToggleButton(PERSISTED_GROUP_TITLE);
			const remappedConnection = n8n.canvas.connectionBetweenNodes('Set B', 'Set C');

			await test.step('groups load collapsed: frame is hidden, chevron shows expand caption', async () => {
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(VISIBLE_NODES_AFTER_COLLAPSED_LOAD);
				await expect(n8n.canvas.getNodeGroups()).toHaveCount(1);
				await expect(n8n.canvas.getNodeGroupTitle(PERSISTED_GROUP_TITLE)).toBeVisible();
				await expect(frame).toBeHidden();
				await expect(toggle).toHaveAttribute('aria-label', 'Expand');
			});

			await test.step('deleting a remapped collapsed-group connection clears it from workflow data', async () => {
				await n8n.canvas.clickZoomToFitButton();
				await n8n.canvas.waitForCanvasZoomSettled();
				await n8n.canvas.deleteConnectionBetweenNodes('Set B', 'Set C');
				await expect(remappedConnection).not.toBeAttached();
				await expect
					.poll(
						async () =>
							(await n8n.api.workflows.getWorkflow(workflowId)).connections['Set B']?.main.flat() ??
							[],
					)
					.toEqual([]);
			});

			await test.step('clicking the chevron expands the group: frame and chevron caption flip', async () => {
				await n8n.canvas.toggleNodeGroup(PERSISTED_GROUP_TITLE);
				await expect(frame).toBeVisible();
				await expect(toggle).toHaveAttribute('aria-label', 'Collapse');
				await expect(n8n.canvas.nodeByName('Set B')).toBeVisible();
				await expect(remappedConnection).not.toBeAttached();
			});

			await test.step('a group expanded by the user reloads expanded', async () => {
				await n8n.page.reload();

				await expect(frame).toBeVisible();
				await expect(toggle).toHaveAttribute('aria-label', 'Collapse');
				await expect(n8n.canvas.nodeByName('Set B')).toBeVisible();
				await expect(remappedConnection).not.toBeAttached();
			});
		});
	},
);
