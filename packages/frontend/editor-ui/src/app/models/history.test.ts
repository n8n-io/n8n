import { describe, expect, it, vi, afterEach } from 'vitest';
import type { IWorkflowGroup } from 'n8n-workflow';

import {
	AddNodeGroupCommand,
	ChangeNodeVersionCommand,
	type NodeVersionConnection,
	type NodeVersionSnapshot,
	type RevertChangeNodeVersionPayload,
	RemoveNodeGroupCommand,
	UpdateNodeGroupCommand,
	historyBus,
} from './history';

const group = (overrides: Partial<IWorkflowGroup> = {}): IWorkflowGroup => ({
	id: 'group-1',
	name: 'Group 1',
	nodeIds: ['a', 'b'],
	...overrides,
});

describe('node group history commands', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('AddNodeGroupCommand', () => {
		it('reverses to a RemoveNodeGroupCommand for the same group', () => {
			const command = new AddNodeGroupCommand(group(), 1);
			const reverse = command.getReverseCommand(2);

			expect(reverse).toBeInstanceOf(RemoveNodeGroupCommand);
			expect((reverse as RemoveNodeGroupCommand).group).toEqual(group());
		});

		it('clones the group so later mutations do not leak into the command', () => {
			const original = group();
			const command = new AddNodeGroupCommand(original, 1);

			original.nodeIds.push('c');
			original.name = 'changed';

			expect(command.group.nodeIds).toEqual(['a', 'b']);
			expect(command.group.name).toBe('Group 1');
		});

		it('is equal to another add command for the same group id', () => {
			const a = new AddNodeGroupCommand(group(), 1);
			const b = new AddNodeGroupCommand(group({ name: 'renamed' }), 2);
			const c = new AddNodeGroupCommand(group({ id: 'group-2' }), 3);

			expect(a.isEqualTo(b)).toBe(true);
			expect(a.isEqualTo(c)).toBe(false);
		});

		it('emits revertAddNodeGroup on revert', async () => {
			const emit = vi.spyOn(historyBus, 'emit');
			const command = new AddNodeGroupCommand(group(), 1);

			await command.revert();

			expect(emit).toHaveBeenCalledWith('revertAddNodeGroup', { group: group() });
		});
	});

	describe('RemoveNodeGroupCommand', () => {
		it('reverses to an AddNodeGroupCommand for the same group', () => {
			const command = new RemoveNodeGroupCommand(group(), 1);
			const reverse = command.getReverseCommand(2);

			expect(reverse).toBeInstanceOf(AddNodeGroupCommand);
			expect((reverse as AddNodeGroupCommand).group).toEqual(group());
		});

		it('emits revertRemoveNodeGroup on revert', async () => {
			const emit = vi.spyOn(historyBus, 'emit');
			const command = new RemoveNodeGroupCommand(group(), 1);

			await command.revert();

			expect(emit).toHaveBeenCalledWith('revertRemoveNodeGroup', { group: group() });
		});
	});

	describe('UpdateNodeGroupCommand', () => {
		it('reverses by swapping before and after snapshots', () => {
			const before = group({ nodeIds: ['a', 'b'] });
			const after = group({ nodeIds: ['a', 'b', 'c'] });
			const command = new UpdateNodeGroupCommand(before, after, 1);

			const reverse = command.getReverseCommand(2) as UpdateNodeGroupCommand;

			expect(reverse.before).toEqual(after);
			expect(reverse.after).toEqual(before);
		});

		it('is equal only when both snapshots match', () => {
			const before = group({ nodeIds: ['a', 'b'] });
			const after = group({ nodeIds: ['a', 'b', 'c'] });

			const a = new UpdateNodeGroupCommand(before, after, 1);
			const b = new UpdateNodeGroupCommand(before, after, 2);
			const c = new UpdateNodeGroupCommand(before, group({ nodeIds: ['a'] }), 3);

			expect(a.isEqualTo(b)).toBe(true);
			expect(a.isEqualTo(c)).toBe(false);
		});

		it('emits revertUpdateNodeGroup with the before snapshot on revert', async () => {
			const emit = vi.spyOn(historyBus, 'emit');
			const before = group({ nodeIds: ['a', 'b'] });
			const after = group({ nodeIds: ['a', 'b', 'c'] });
			const command = new UpdateNodeGroupCommand(before, after, 1);

			await command.revert();

			expect(emit).toHaveBeenCalledWith('revertUpdateNodeGroup', { group: before });
		});
	});
});

describe('ChangeNodeVersionCommand', () => {
	const before = (): NodeVersionSnapshot => ({
		name: 'HTTP',
		typeVersion: 1,
		parameters: { url: 'https://n8n.io', options: { timeout: 10 } },
		credentials: { httpBasicAuth: { id: 'c1', name: 'Basic' } },
	});
	const after = (): NodeVersionSnapshot => ({
		name: 'HTTP',
		typeVersion: 2,
		parameters: { url: 'https://n8n.io' },
		credentials: { httpBasicAuth: { id: 'c1', name: 'Basic' } },
	});
	const restored: NodeVersionConnection[] = [
		[
			{ nodeId: 'node-1', type: 'main', index: 1 },
			{ nodeId: 'set-1', type: 'main', index: 0 },
		],
	];
	const removed: NodeVersionConnection[] = [
		[
			{ nodeId: 'node-1', type: 'main', index: 0 },
			{ nodeId: 'code-1', type: 'main', index: 0 },
		],
	];

	const handlers: Array<(payload: RevertChangeNodeVersionPayload) => void> = [];
	const listen = (handler: (payload: RevertChangeNodeVersionPayload) => void) => {
		handlers.push(handler);
		historyBus.on('revertChangeNodeVersion', handler);
	};
	const revertAndCapture = async (command: ChangeNodeVersionCommand) => {
		const payloads: RevertChangeNodeVersionPayload[] = [];
		const handler = (payload: RevertChangeNodeVersionPayload) => payloads.push(payload);
		listen(handler);
		await command.revert();
		return payloads[0];
	};

	afterEach(() => {
		handlers.splice(0).forEach((handler) => historyBus.off('revertChangeNodeVersion', handler));
	});

	it('emits revertChangeNodeVersion with the before snapshot and the connections from before', async () => {
		const source = { ...before(), id: 'node-1', position: [0, 0], disabled: true };
		const command = new ChangeNodeVersionCommand('node-1', source, after(), restored, removed, 1);

		const payload = await revertAndCapture(command);

		expect(payload).toEqual({
			nodeId: 'node-1',
			restoreTo: before(),
			fromVersion: 2,
			connections: restored,
			onBeforeRevert: expect.any(Function),
			onStale: expect.any(Function),
		});
	});

	it('copies the node so later mutations do not leak into the command', async () => {
		const source = before();
		const afterSource = after();
		const command = new ChangeNodeVersionCommand('node-1', source, afterSource, [], [], 1);

		source.typeVersion = 3;
		(source.parameters.options as { timeout: number }).timeout = 99;
		source.credentials!.httpBasicAuth.name = 'changed';
		afterSource.parameters.url = 'https://changed.example';
		afterSource.credentials!.httpBasicAuth.name = 'changed';

		expect((await revertAndCapture(command)).restoreTo).toEqual(before());
		const reverse = command.getReverseCommand(2) as ChangeNodeVersionCommand;
		expect((await revertAndCapture(reverse)).restoreTo).toEqual(after());
	});

	it('reverses by swapping the snapshots and the two connection lists', async () => {
		const command = new ChangeNodeVersionCommand('node-1', before(), after(), restored, removed, 1);

		const payload = await revertAndCapture(
			command.getReverseCommand(2) as ChangeNodeVersionCommand,
		);

		expect(payload).toMatchObject({
			nodeId: 'node-1',
			restoreTo: after(),
			fromVersion: 1,
			connections: removed,
		});
	});

	it('reverses to a copy of the live node handed to onBeforeRevert', async () => {
		const live: NodeVersionSnapshot = {
			name: 'HTTP renamed',
			typeVersion: 2,
			parameters: { url: 'https://edited.example', options: { timeout: 5 } },
			credentials: { httpBasicAuth: { id: 'c2', name: 'Other' } },
		};
		const expected = structuredClone(live);
		const command = new ChangeNodeVersionCommand('node-1', before(), after(), [], [], 1);
		listen(({ onBeforeRevert }) => onBeforeRevert(live, []));

		await command.revert();
		(live.parameters.options as { timeout: number }).timeout = 99;
		live.credentials!.httpBasicAuth.name = 'changed';
		const reverse = command.getReverseCommand(2) as ChangeNodeVersionCommand;

		const payload = await revertAndCapture(reverse);
		expect(payload.restoreTo).toEqual(expected);
		expect(payload.fromVersion).toBe(1);
	});

	it('reverses to the live connections handed to onBeforeRevert', async () => {
		const command = new ChangeNodeVersionCommand('node-1', before(), after(), restored, removed, 1);
		listen(({ onBeforeRevert }) => onBeforeRevert(after(), restored));

		await command.revert();
		const payload = await revertAndCapture(
			command.getReverseCommand(2) as ChangeNodeVersionCommand,
		);

		expect(payload.connections).toEqual(restored);
	});

	it('marks itself stale when the listener reports the node gone or on another version', async () => {
		const command = new ChangeNodeVersionCommand('node-1', before(), after(), [], [], 1);
		listen(({ onStale }) => onStale());

		await command.revert();

		expect(command.reverted).toBe(false);
		expect(command.stale).toBe(true);
	});

	it('reverses to the after snapshot when onBeforeRevert is not called', async () => {
		const command = new ChangeNodeVersionCommand('node-1', before(), after(), [], [], 1);

		await command.revert();

		const payload = await revertAndCapture(
			command.getReverseCommand(2) as ChangeNodeVersionCommand,
		);
		expect(payload.restoreTo).toEqual(after());
	});

	it('is equal only for the same node id and the same version pair', () => {
		const command = new ChangeNodeVersionCommand('node-1', before(), after(), [], [], 1);

		expect(
			command.isEqualTo(
				new ChangeNodeVersionCommand('node-1', before(), { ...after(), parameters: {} }, [], [], 2),
			),
		).toBe(true);
		expect(
			command.isEqualTo(new ChangeNodeVersionCommand('node-2', before(), after(), [], [], 2)),
		).toBe(false);
		expect(
			command.isEqualTo(
				new ChangeNodeVersionCommand('node-1', before(), { ...after(), typeVersion: 3 }, [], [], 2),
			),
		).toBe(false);
		expect(
			command.isEqualTo(
				new ChangeNodeVersionCommand(
					'node-1',
					{ ...before(), typeVersion: 1.5 },
					after(),
					[],
					[],
					2,
				),
			),
		).toBe(false);
		expect(command.isEqualTo(command.getReverseCommand(2))).toBe(false);
	});
});
