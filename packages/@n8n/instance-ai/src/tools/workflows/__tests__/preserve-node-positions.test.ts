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

		it('moves an added member of a new group off its existing members', async () => {
			// B was moved right by hand, so the build's spot for N lands on it.
			const saved = workflow([
				node('Gmail', [400, 208]),
				node('A', [400, 400]),
				node('B', [880, 400]),
			]);
			const built = {
				...workflow([
					node('Gmail', [400, 0]),
					node('A', [400, 192]),
					node('B', [624, 192]),
					node('N', [848, 192]),
				]),
				nodeGroups: [{ id: 'g', name: 'Group', nodeIds: ['a', 'b', 'n'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				Gmail: [400, 208],
				A: [400, 528],
				B: [880, 528],
				N: [976, 720],
			});
		});

		it('moves a new group whose chip lands on the chip of another group', async () => {
			// B sits below the chip of A's group. Its own chip lands on that chip.
			const group = { id: 'g1', name: 'First', nodeIds: ['a'] };
			const saved = {
				...workflow([node('A', [400, 400]), node('B', [400, 400])]),
				nodeGroups: [group],
			};
			const built = {
				...workflow([node('A', [0, 0]), node('B', [224, 0])]),
				nodeGroups: [group, { id: 'g2', name: 'Second', nodeIds: ['b'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({ A: [400, 400], B: [400, 592] });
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

	describe('nodes that change group', () => {
		// A collapsed group shows as a chip 400px wide. The node or group saved to the
		// right of the chip shares coordinates with the hidden member E.
		const first = { id: 'g1', name: 'First', nodeIds: ['a', 'b', 'e'] };
		const firstMembers = [node('A', [400, 400]), node('B', [624, 400]), node('E', [848, 400])];
		const builtRow = (...names: string[]) =>
			names.map((name, index) => node(name, [index * 224, 0]));

		it('lays the members of a merged group out beside the members that stay', async () => {
			const saved = {
				...workflow([...firstMembers, node('C', [928, 400]), node('D', [1152, 400])]),
				nodeGroups: [first, { id: 'g2', name: 'Second', nodeIds: ['c', 'd'] }],
			};
			const built = {
				...workflow(builtRow('A', 'B', 'E', 'C', 'D')),
				nodeGroups: [{ ...first, nodeIds: ['a', 'b', 'e', 'c', 'd'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [400, 400],
				B: [624, 400],
				E: [848, 400],
				C: [1072, 400],
				D: [1296, 400],
			});
		});

		it('keeps the chip where the first of two merged groups had it', async () => {
			// The second group is larger, but the chip of the first group comes first.
			const saved = {
				...workflow([
					node('A', [400, 400]),
					node('B', [624, 400]),
					node('C', [1000, 400]),
					node('D', [1224, 400]),
					node('E', [1448, 400]),
				]),
				nodeGroups: [
					{ id: 'g1', name: 'First', nodeIds: ['a', 'b'] },
					{ id: 'g2', name: 'Second', nodeIds: ['c', 'd', 'e'] },
				],
			};
			const built = {
				...workflow(builtRow('A', 'B', 'C', 'D', 'E')),
				nodeGroups: [{ id: 'g1', name: 'First', nodeIds: ['a', 'b', 'c', 'd', 'e'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [400, 400],
				B: [624, 400],
				C: [848, 400],
				D: [1072, 400],
				E: [1296, 400],
			});
		});

		it('places a free node that joins a group beside its members', async () => {
			const saved = {
				...workflow([...firstMembers, node('F', [928, 400])]),
				nodeGroups: [first],
			};
			const built = {
				...workflow(builtRow('A', 'B', 'E', 'F')),
				nodeGroups: [{ ...first, nodeIds: ['a', 'b', 'e', 'f'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built).F).toEqual([1072, 400]);
		});

		it('places a node that moves to another group beside its new members', async () => {
			const second = { id: 'g2', name: 'Second', nodeIds: ['c', 'd'] };
			const saved = {
				...workflow([...firstMembers, node('C', [928, 400]), node('D', [1152, 400])]),
				nodeGroups: [first, second],
			};
			const built = {
				...workflow([...builtRow('A', 'B', 'E', 'C'), node('D', [528, 0])]),
				nodeGroups: [
					{ ...first, nodeIds: ['a', 'b', 'e', 'c'] },
					{ ...second, nodeIds: ['d'] },
				],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [400, 400],
				B: [624, 400],
				E: [848, 400],
				C: [1072, 400],
				// D is alone in its group now, so it takes the corner that the chip hangs off.
				D: [928, 400],
			});
		});

		it('lays the whole group out as the build did when an existing node joins it', async () => {
			// E was moved out of the row by hand. The build's row replaces that arrangement.
			const saved = {
				...workflow([
					node('A', [400, 400]),
					node('B', [624, 400]),
					node('E', [848, 720]),
					node('F', [928, 400]),
				]),
				nodeGroups: [first],
			};
			const built = {
				...workflow(builtRow('A', 'B', 'E', 'F')),
				nodeGroups: [{ ...first, nodeIds: ['a', 'b', 'e', 'f'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [400, 400],
				B: [624, 400],
				E: [848, 400],
				F: [1072, 400],
			});
		});

		it('places the members of a removed group as the build did', async () => {
			// The members were hidden behind the chip, so they have no place on the canvas.
			const saved = {
				...workflow([...firstMembers, node('F', [928, 400])]),
				nodeGroups: [first],
			};
			const built = workflow(builtRow('A', 'B', 'E', 'F'), {
				...wire('A', 'B'),
				...wire('B', 'E'),
				...wire('E', 'F'),
			});

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [256, 400],
				B: [480, 400],
				E: [704, 400],
				F: [928, 400],
			});
		});

		it('keeps the arrangement of a group when a node is added to it', async () => {
			// E was moved out of the row by hand. It stays there, and N goes next to it.
			const members = [node('A', [400, 400]), node('B', [624, 400]), node('E', [848, 720])];
			const saved = { ...workflow(members), nodeGroups: [first] };
			const built = {
				...workflow(builtRow('A', 'B', 'E', 'N'), { ...wire('B', 'E'), ...wire('E', 'N') }),
				nodeGroups: [{ ...first, nodeIds: ['a', 'b', 'e', 'n'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [400, 400],
				B: [624, 400],
				E: [848, 720],
				N: [1072, 720],
			});
		});

		it('gives the chip of a group that splits to the part that keeps its id', async () => {
			const saved = {
				...workflow([...firstMembers, node('F', [1400, 264])]),
				nodeGroups: [first],
			};
			const names = ['A', 'B', 'E', 'F'];
			const built = {
				...workflow(
					builtRow(...names),
					Object.assign({}, ...names.slice(1).map((name, i) => wire(names[i], name))),
				),
				nodeGroups: [
					{ id: 'g2', name: 'Second', nodeIds: ['a', 'b'] },
					{ ...first, nodeIds: ['e'] },
				],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			// E takes the corner of the saved chip. The new group is placed below the chip.
			expect(positionsByName(built)).toEqual({
				A: [336, 592],
				B: [560, 592],
				E: [400, 400],
				F: [1400, 264],
			});
		});

		it('follows the group when the user moved it away from the other nodes', async () => {
			const group = { id: 'g', name: 'Group', nodeIds: ['a', 'b'] };
			const saved = {
				...workflow([
					node('Trigger', [0, 0]),
					node('X', [224, 0]),
					node('Y', [448, 0]),
					node('F', [896, 0]),
					node('A', [400, 2000]),
					node('B', [624, 2000]),
				]),
				nodeGroups: [group],
			};
			const built = {
				...workflow([
					node('Trigger', [0, 0]),
					node('X', [224, 0]),
					node('Y', [448, 0]),
					node('A', [728, 144]),
					node('B', [952, 144]),
					node('F', [1176, 144]),
				]),
				nodeGroups: [{ ...group, nodeIds: ['a', 'b', 'f'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built).F).toEqual([848, 2000]);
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

		it('keeps the added nodes after an inserted node beside it', async () => {
			// P and Q sit far from the rest, so the canvas-wide offset is wrong for them.
			const saved = workflow([
				node('A', [0, 0]),
				node('B', [224, 0]),
				node('C', [448, 0]),
				node('P', [1000, 496]),
				node('Q', [1224, 496]),
			]);
			const built = workflow(
				[
					node('A', [0, 0]),
					node('B', [224, 0]),
					node('C', [448, 0]),
					node('P', [0, 192]),
					node('N1', [224, 192]),
					node('N2', [448, 192]),
					node('Q', [672, 192]),
				],
				{ ...wire('P', 'N1'), ...wire('N1', 'N2'), ...wire('N2', 'Q') },
			);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			const { N1, N2, Q } = positionsByName(built);
			expect(N1).toEqual([1232, 496]);
			expect(N2).toEqual([1456, 496]);
			expect(Q).toEqual([1672, 496]);
		});

		it('keeps the chip of a group in place when a node is added at its start', async () => {
			const group = { id: 'g', name: 'Group', nodeIds: ['a', 'b'] };
			const saved = {
				...workflow([node('Trigger', [0, 0]), node('A', [1008, 400]), node('B', [1232, 400])]),
				nodeGroups: [group],
			};
			const built = {
				...workflow(
					[node('Trigger', [0, 0]), node('N', [224, 0]), node('A', [448, 0]), node('B', [672, 0])],
					{ ...wire('Trigger', 'N'), ...wire('N', 'A'), ...wire('A', 'B') },
				),
				nodeGroups: [{ ...group, nodeIds: ['n', 'a', 'b'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			// N takes the corner that the chip hangs off, and the members move right.
			expect(positionsByName(built)).toEqual({
				Trigger: [0, 0],
				N: [1008, 400],
				A: [1232, 400],
				B: [1456, 400],
			});
		});

		it('moves a new group off the chip of the existing group it is wired to', async () => {
			const group = { id: 'g1', name: 'First', nodeIds: ['a', 'b'] };
			const saved = {
				...workflow([node('A', [400, 400]), node('B', [624, 400])]),
				nodeGroups: [group],
			};
			const built = {
				...workflow(
					[
						node('A', [0, 0]),
						node('B', [224, 0]),
						node('N', [448, 0]),
						node('X', [304, 0]),
						node('Y', [528, 0]),
					],
					{ ...wire('B', 'N'), ...wire('N', 'X'), ...wire('X', 'Y') },
				),
				nodeGroups: [
					{ ...group, nodeIds: ['a', 'b', 'n'] },
					{ id: 'g2', name: 'Second', nodeIds: ['x', 'y'] },
				],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [400, 400],
				B: [624, 400],
				N: [848, 400],
				X: [704, 592],
				Y: [928, 592],
			});
		});

		it('keeps a new AI sub-node with the added node that it belongs to', async () => {
			// P sits far from the rest, so the canvas-wide offset is wrong for its new child.
			const saved = workflow([node('A', [0, 0]), node('B', [224, 0]), node('P', [1000, 496])]);
			const built = workflow(
				[
					node('A', [0, 0]),
					node('B', [224, 0]),
					node('P', [0, 192]),
					node('Agent', [224, 192]),
					node('Model', [240, 400]),
				],
				{
					...wire('P', 'Agent'),
					Model: { ai_languageModel: [[{ node: 'Agent', type: 'ai_languageModel', index: 0 }]] },
				},
			);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			const { Agent, Model } = positionsByName(built);
			expect(Agent).toEqual([1232, 496]);
			expect(Model).toEqual([1248, 704]);
		});

		it('moves a group down when the room for an inserted node puts its chip on a node', async () => {
			const group = { id: 'g', name: 'Group', nodeIds: ['g1', 'g2'] };
			const saved = {
				...workflow([
					node('A', [0, 264]),
					node('G1', [400, 400]),
					node('G2', [624, 400]),
					node('D', [1000, 264]),
				]),
				nodeGroups: [group],
			};
			const built = {
				...workflow(
					[
						node('A', [0, 0]),
						node('X', [224, 0]),
						node('G1', [704, 136]),
						node('G2', [928, 136]),
						node('D', [0, 300]),
					],
					{ ...wire('A', 'X'), ...wire('X', 'G1'), ...wire('G1', 'G2') },
				),
				nodeGroups: [group],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [0, 264],
				X: [224, 272],
				G1: [704, 592],
				G2: [928, 592],
				D: [1000, 264],
			});
		});

		it('leaves a group in place when an inserted node needs no room', async () => {
			// The chip touches D on the saved canvas. The gap before the group is wide
			// enough for X, so the group does not move.
			const group = { id: 'g', name: 'Group', nodeIds: ['g1', 'g2'] };
			const saved = {
				...workflow([
					node('P', [0, 264]),
					node('G1', [1000, 400]),
					node('G2', [1224, 400]),
					node('D', [1000, 208]),
				]),
				nodeGroups: [group],
			};
			const built = {
				...workflow(
					[
						node('P', [0, 0]),
						node('X', [224, 0]),
						node('G1', [504, 136]),
						node('G2', [728, 136]),
						node('D', [0, 300]),
					],
					{ ...wire('P', 'X'), ...wire('X', 'G1'), ...wire('G1', 'G2') },
				),
				nodeGroups: [group],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			const { G1, G2 } = positionsByName(built);
			expect(G1).toEqual([1000, 400]);
			expect(G2).toEqual([1224, 400]);
		});

		it('leaves a group in place when only an added node wired after it lands on a node', async () => {
			const group = { id: 'g', name: 'Group', nodeIds: ['a', 'b'] };
			const saved = {
				...workflow([node('A', [400, 400]), node('B', [624, 400]), node('D', [1000, 264])]),
				nodeGroups: [group],
			};
			const built = {
				...workflow(
					[
						node('A', [0, 0]),
						node('B', [224, 0]),
						node('N', [448, 0]),
						node('X', [600, -136]),
						node('D', [0, 300]),
					],
					{ ...wire('A', 'B'), ...wire('B', 'N'), ...wire('N', 'X') },
				),
				nodeGroups: [{ ...group, nodeIds: ['a', 'b', 'n'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built)).toEqual({
				A: [400, 400],
				B: [624, 400],
				N: [848, 400],
				X: [1008, 464],
				D: [1000, 264],
			});
		});

		it('moves a node off the node that a moving chip brought onto it', async () => {
			// The chip lands on D and moves down. It takes N along, but C stays with E.
			const group = { id: 'g', name: 'Group', nodeIds: ['a', 'b', 'z'] };
			const saved = {
				...workflow([
					node('D', [400, 208]),
					node('A', [400, 400]),
					node('B', [624, 400]),
					node('Z', [848, 400]),
					node('E', [624, 528]),
				]),
				nodeGroups: [group],
			};
			const built = {
				...workflow(
					[
						node('D', [0, -192]),
						node('A', [0, 0]),
						node('B', [224, 0]),
						node('E', [224, 128]),
						node('N', [448, 0]),
						node('C', [448, 128]),
					],
					{ ...wire('A', 'B'), ...wire('B', 'N'), ...wire('N', 'C'), ...wire('E', 'C') },
				),
				nodeGroups: [{ ...group, nodeIds: ['a', 'b'] }],
			};

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			const { N, C } = positionsByName(built);
			expect(N).toEqual([848, 528]);
			expect(C).toEqual([848, 720]);
		});

		it('pushes an added node clear of a survivor it would have landed on', async () => {
			// D sits in the spot next to B, where the build puts the new node.
			const saved = workflow([node('A', [100, 100]), node('B', [300, 100]), node('D', [524, 100])]);
			const built = workflow(
				[node('A', [0, 0]), node('B', [224, 0]), node('C', [448, 0]), node('D', [448, 192])],
				wire('B', 'C'),
			);

			await preserveExistingNodePositions(built, 'wf-1', contextReturning(saved));

			expect(positionsByName(built).D).toEqual([524, 100]);
			// Placed next to B at x=524, snapped to the 16px grid, then pushed below D.
			expect(positionsByName(built).C).toEqual([528, 288]);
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

		it('makes room at the front of a new group for an added node', async () => {
			// N joins existing node X in a new group. The chip hangs off the place of X, so
			// N takes that place and X moves right.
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
				N: [432, 560],
				X: [640, 560],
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
