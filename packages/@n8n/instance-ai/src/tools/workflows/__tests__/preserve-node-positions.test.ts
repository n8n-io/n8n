import type { NodeJSON, WorkflowJSON } from '@n8n/workflow-sdk';

import type { InstanceAiContext } from '../../../types';
import { preserveExistingNodePositions } from '../preserve-node-positions';

const node = (name: string, position: [number, number], type = 'n8n-nodes-base.set'): NodeJSON => ({
	id: name.toLowerCase().replaceAll(' ', '-'),
	name,
	type,
	typeVersion: 1,
	position,
	parameters: {},
});

const sticky = (name: string, position: [number, number]): NodeJSON =>
	node(name, position, 'n8n-nodes-base.stickyNote');

const workflow = (nodes: NodeJSON[], connections: WorkflowJSON['connections'] = {}): WorkflowJSON =>
	({ name: 'Workflow', nodes, connections }) as WorkflowJSON;

/** `A → B` on the main output. */
const wire = (from: string, to: string) => ({
	[from]: { main: [[{ node: to, type: 'main', index: 0 }]] },
});

const contextReturning = (existing: WorkflowJSON) =>
	({
		workflowService: { getAsWorkflowJSON: vi.fn().mockResolvedValue(existing) },
	}) as unknown as InstanceAiContext;

const positionsByName = (json: WorkflowJSON): Record<string, [number, number]> =>
	Object.fromEntries(json.nodes.map((n) => [n.name ?? '', n.position]));

describe('preserveExistingNodePositions', () => {
	describe('surviving nodes', () => {
		it('restores every saved position when the build re-laid out the whole canvas', async () => {
			// Two disconnected nodes parked to the right of the flow, which the layout
			// engine treats as their own components and collapses onto its origin column.
			const saved = workflow([
				node('Schedule Trigger', [320, 480]),
				node('Settings', [528, 480]),
				node('Notify owner', [4480, 800]),
				node('Notify team', [4480, 592]),
				sticky('Sticky Note', [1584, 160]),
			]);
			const built = workflow(
				[
					node('Schedule Trigger', [0, 0]),
					node('Settings', [208, 0]),
					node('Notify owner', [0, 300]),
					node('Notify team', [0, 450]),
					sticky('Sticky Note', [0, 600]),
				],
				wire('Schedule Trigger', 'Settings'),
			);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual(positionsByName(saved));
		});

		it('leaves positions untouched when the build already matched the saved canvas', async () => {
			const saved = workflow([node('A', [320, 480]), node('B', [528, 480])]);
			const built = workflow([node('A', [320, 480]), node('B', [528, 480])]);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({ A: [320, 480], B: [528, 480] });
		});

		it('ignores a workflow whose nodes were all replaced, leaving the fresh layout', async () => {
			const saved = workflow([node('Old name', [4000, 900])]);
			const built = workflow([node('New name', [0, 0])]);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({ 'New name': [0, 0] });
		});

		it('follows a renamed node by its id', async () => {
			const saved = workflow([node('Old name', [4000, 900]), node('Other', [4208, 900])]);
			const built = workflow([
				{ ...node('New name', [0, 0]), id: 'old-name' },
				node('Other', [208, 0]),
			]);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({ 'New name': [4000, 900], Other: [4208, 900] });
		});

		it('does not hand a position claimed by id out again by name', async () => {
			// "A" was renamed to "B" (same id) and a new node took the name "A".
			const saved = workflow([node('A', [4000, 900])]);
			const built = workflow([
				{ ...node('B', [0, 0]), id: 'a' },
				{ ...node('A', [208, 0]), id: 'fresh' },
			]);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built).B).toEqual([4000, 900]);
			expect(positionsByName(built).A).not.toEqual([4000, 900]);
		});
	});

	describe('regrouped nodes', () => {
		it('moves existing nodes put in a new group when its chip lands on a node', async () => {
			// The chip hangs 136px above A and B, so it covers Gmail.
			const saved = workflow([
				node('Gmail', [400, 208]),
				node('A', [400, 400]),
				node('B', [624, 400]),
			]);
			const built = {
				...workflow([node('Gmail', [400, 0]), node('A', [400, 192]), node('B', [624, 192])]),
				nodeGroups: [{ id: 'g', name: 'Group', nodeIds: ['a', 'b'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				Gmail: [400, 208],
				A: [400, 528],
				B: [624, 528],
			});
		});

		it('keeps an added member beside the existing member it joins in a new group', async () => {
			// N joins X in a new group. The chip hangs off X onto Gmail, and the column
			// above Gmail leaves no room to lift the chip by moving N up.
			const column = [1, 2, 3].map((i) => node(`Above ${i}`, [400, 208 - i * 192]));
			const saved = workflow([...column, node('Gmail', [400, 208]), node('X', [400, 400])]);
			const built = {
				...workflow([
					...column.map((above) => node(above.name ?? '', [400, above.position[1] - 208])),
					node('Gmail', [400, 0]),
					node('X', [400, 192]),
					node('N', [624, 192]),
				]),
				nodeGroups: [{ id: 'g', name: 'Group', nodeIds: ['x', 'n'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			const { Gmail, X, N } = positionsByName(built);
			expect(Gmail).toEqual([400, 208]);
			expect(X).toEqual([400, 528]);
			expect(N).toEqual([624, 528]);
		});

		it('takes an added node wired after a regrouped group along with the group', async () => {
			const saved = workflow(
				[node('Gmail', [400, 208]), node('A', [400, 400]), node('B', [624, 400])],
				wire('A', 'B'),
			);
			const built = {
				...workflow(
					[
						node('Gmail', [400, 0]),
						node('A', [400, 192]),
						node('B', [624, 192]),
						node('Slack', [848, 192]),
					],
					{ ...wire('A', 'B'), ...wire('B', 'Slack') },
				),
				nodeGroups: [{ id: 'g', name: 'Group', nodeIds: ['a', 'b'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				Gmail: [400, 208],
				A: [400, 528],
				B: [624, 528],
				Slack: [848, 528],
			});
		});

		it('leaves an added node wired to a node outside a regrouped group with that node', async () => {
			const saved = workflow(
				[node('Gmail', [400, 208]), node('A', [400, 400]), node('B', [624, 400])],
				wire('A', 'B'),
			);
			const built = {
				...workflow(
					[
						node('Gmail', [400, 0]),
						node('A', [400, 192]),
						node('B', [624, 192]),
						node('Merge', [848, 96]),
					],
					{ ...wire('A', 'B'), ...wire('B', 'Merge'), ...wire('Gmail', 'Merge') },
				),
				nodeGroups: [{ id: 'g', name: 'Group', nodeIds: ['a', 'b'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built).Merge).toEqual([848, 304]);
			expect(positionsByName(built).B).toEqual([624, 528]);
		});

		it('leaves an added node wired to a node outside a regrouped group behind, also through another added node', async () => {
			const saved = workflow(
				[
					node('Gmail', [400, 208]),
					node('A', [400, 400]),
					node('B', [624, 400]),
					node('D', [1072, 208]),
				],
				wire('A', 'B'),
			);
			const built = {
				...workflow(
					[
						node('Gmail', [400, 0]),
						node('A', [400, 192]),
						node('B', [624, 192]),
						node('D', [1072, 0]),
						node('N', [848, 192]),
						node('C', [1072, 192]),
					],
					{ ...wire('A', 'B'), ...wire('B', 'N'), ...wire('N', 'C'), ...wire('D', 'C') },
				),
				nodeGroups: [{ id: 'g', name: 'Group', nodeIds: ['a', 'b'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			const { B, N, C } = positionsByName(built);
			expect(B).toEqual([624, 528]);
			expect(N).toEqual([848, 528]);
			expect(C).toEqual([1072, 400]);
		});

		it('leaves a saved group in place even when its chip touches a node', async () => {
			const group = { id: 'g', name: 'Group', nodeIds: ['a', 'b'] };
			const saved = {
				...workflow([node('Gmail', [400, 208]), node('A', [400, 400]), node('B', [624, 400])]),
				nodeGroups: [group],
			};
			const built = {
				...workflow([node('Gmail', [400, 0]), node('A', [400, 192]), node('B', [624, 192])]),
				nodeGroups: [group],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual(positionsByName(saved));
		});
	});

	describe('added nodes', () => {
		it('translates a node added by a full re-layout into the saved frame', async () => {
			const saved = workflow([node('Schedule Trigger', [320, 480]), node('Settings', [528, 480])]);
			const built = workflow(
				[
					node('Schedule Trigger', [0, 0]),
					node('Settings', [208, 0]),
					node('Read Sheet', [416, 0]),
				],
				{ ...wire('Schedule Trigger', 'Settings'), ...wire('Settings', 'Read Sheet') },
			);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			// Both survivors shifted by [320, 480], so the added node shifts with them.
			expect(positionsByName(built)).toEqual({
				'Schedule Trigger': [320, 480],
				Settings: [528, 480],
				'Read Sheet': [736, 480],
			});
		});

		it('anchors on a wired neighbour when the build kept the survivors in place', async () => {
			// The layout engine skips nodes that already carry a position, so the added
			// node is the only one it placed — in a frame unrelated to the saved canvas.
			const saved = workflow([node('Schedule Trigger', [320, 480]), node('Settings', [528, 480])]);
			const built = workflow(
				[
					node('Schedule Trigger', [320, 480]),
					node('Settings', [528, 480]),
					node('Read Sheet', [416, 0]),
				],
				{ ...wire('Schedule Trigger', 'Settings'), ...wire('Settings', 'Read Sheet') },
			);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			// One full step to the right of its parent, not back at the layout origin.
			expect(positionsByName(built)['Read Sheet']).toEqual([752, 480]);
		});

		it('parks an added node below the saved graph when nothing wires it to a survivor', async () => {
			const saved = workflow([node('Schedule Trigger', [320, 480]), node('Settings', [528, 480])]);
			const built = workflow([
				node('Schedule Trigger', [320, 480]),
				node('Settings', [528, 480]),
				node('Orphan', [0, 0]),
			]);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built).Orphan).toEqual([320, 672]);
		});

		it('moves the nodes after an inserted node right to make room for it', async () => {
			const saved = workflow([node('A', [0, 0]), node('B', [224, 0]), node('Other', [0, 400])]);
			const built = workflow(
				[node('A', [0, 0]), node('X', [224, 0]), node('B', [448, 0]), node('Other', [0, 200])],
				{ ...wire('A', 'X'), ...wire('X', 'B') },
			);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [0, 0],
				X: [224, 0],
				B: [448, 0],
				Other: [0, 400],
			});
		});

		it('pushes an added node clear of a survivor it would have landed on', async () => {
			// D was dragged well to the right, so the median translation drops the new
			// node right on top of it.
			const saved = workflow([node('A', [100, 100]), node('B', [300, 100]), node('D', [780, 100])]);
			const built = workflow(
				[node('A', [0, 0]), node('B', [224, 0]), node('D', [448, 0]), node('C', [672, 0])],
				wire('D', 'C'),
			);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built).D).toEqual([780, 100]);
			// Translated to x=772, snapped to the 16px grid, then pushed below D.
			expect(positionsByName(built).C).toEqual([768, 288]);
		});

		it('uses the drawn height of a node with many outputs', async () => {
			// The canvas draws a node with four outputs 160px tall, not 96px.
			const saved = workflow([node('Route', [400, 400], 'n8n-nodes-base.switch')]);
			const built = workflow(
				[node('Route', [0, 0], 'n8n-nodes-base.switch'), node('C', [0, 128])],
				{ Route: { main: [[], [], [], [{ node: 'C', type: 'main', index: 0 }]] } },
			);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			// Translated to y=528, inside the Switch, then pushed below it.
			expect(positionsByName(built).C).toEqual([400, 656]);
		});

		it('sizes a node by the outputs its node type declares, also the unwired ones', async () => {
			const saved = workflow([node('Route', [400, 400], 'n8n-nodes-base.switch')]);
			const built = workflow(
				[node('Route', [0, 0], 'n8n-nodes-base.switch'), node('C', [0, 128])],
				wire('Route', 'C'),
			);
			const switchType = {
				description: {
					properties: [],
					inputs: ['main'],
					outputs: ['main', 'main', 'main', 'main'],
				},
			};
			const ctx = {
				...contextReturning(saved),
				nodeTypesProvider: {
					getByNameAndVersion: (type: string) => {
						if (type === 'n8n-nodes-base.switch') return switchType;
						throw new Error(`Unknown node type: ${type}`);
					},
				},
			} as unknown as InstanceAiContext;

			await preserveExistingNodePositions(built, 'wf-1', ctx);

			// One wire, but the canvas draws all four outputs: 160px tall, so C moves below it.
			expect(positionsByName(built).C).toEqual([400, 656]);
		});

		it('pushes an added node clear of a collapsed group header', async () => {
			// The build laid everything out 400px higher. The group header hangs above
			// its members, so C lands on the header without touching a node.
			const saved = workflow([node('M1', [400, 400]), node('M2', [608, 400])]);
			const built = {
				...workflow([node('M1', [400, 0]), node('M2', [608, 0]), node('C', [448, -128])]),
				nodeGroups: [{ id: 'g', name: 'Group', nodeIds: ['m1', 'm2'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			// Pushed below the header. M1 hides behind the collapsed header, so it does not count.
			expect(positionsByName(built).C).toEqual([448, 464]);
		});

		it('moves a new group with all its members when an existing member pins its header onto a node', async () => {
			// N joins existing node X in a new group. The header hangs off X, so moving
			// N alone never clears the header from the trigger.
			const saved = workflow([node('Trigger', [96, 400]), node('X', [432, 560])]);
			const built = {
				...workflow([node('Trigger', [96, 0]), node('N', [224, 160]), node('X', [432, 160])], {
					...wire('Trigger', 'N'),
					...wire('N', 'X'),
				}),
				nodeGroups: [{ id: 'g', name: 'Group', nodeIds: ['n', 'x'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				Trigger: [96, 400],
				X: [432, 720],
				N: [224, 720],
			});
		});

		it('places a group that an existing member pins before the added nodes beside it', async () => {
			// N joins existing node X in a new group. A lands on the chip that X pins.
			const saved = workflow([node('Trigger', [0, 400]), node('X', [448, 560])]);
			const built = {
				...workflow([
					node('Trigger', [0, 0]),
					node('A', [448, 32]),
					node('N', [672, 160]),
					node('X', [448, 160]),
				]),
				nodeGroups: [{ id: 'g', name: 'Group', nodeIds: ['x', 'n'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			// N stays beside X, and A moves below the chip.
			expect(positionsByName(built)).toEqual({
				Trigger: [0, 400],
				A: [448, 624],
				N: [672, 560],
				X: [448, 560],
			});
		});

		it('does not push an added node off a sticky note', async () => {
			const saved = workflow([node('A', [96, 96]), sticky('Sticky Note', [400, 96])]);
			const built = workflow([
				node('A', [0, 0]),
				sticky('Sticky Note', [304, 0]),
				node('C', [304, 0]),
			]);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			// C lands on the sticky and stays there — stickies sit behind nodes.
			expect(positionsByName(built).C).toEqual([400, 96]);
		});
	});

	describe('guards', () => {
		it('skips new workflows without reading anything', async () => {
			const getAsWorkflowJSON = vi.fn();
			const context = { workflowService: { getAsWorkflowJSON } } as unknown as InstanceAiContext;
			const built = workflow([node('A', [0, 0])]);

			await preserveExistingNodePositions(built, undefined, context);

			expect(getAsWorkflowJSON).not.toHaveBeenCalled();
			expect(positionsByName(built)).toEqual({ A: [0, 0] });
		});

		it('fails the update when the saved workflow cannot be loaded', async () => {
			const context = {
				workflowService: {
					getAsWorkflowJSON: vi.fn().mockRejectedValue(new Error('Workflow not found')),
				},
			} as unknown as InstanceAiContext;

			await expect(
				preserveExistingNodePositions(workflow([node('A', [0, 0])]), 'wf-1', context),
			).rejects.toThrow(
				'Failed to load existing workflow wf-1 to preserve node positions: Workflow not found',
			);
		});
	});
});
