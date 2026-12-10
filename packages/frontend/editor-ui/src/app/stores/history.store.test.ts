import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RevertChangeNodeVersionPayload } from '@/app/models/history';
import { ChangeNodeVersionCommand, Command, historyBus } from '@/app/models/history';
import { useHistoryStore } from './history.store';

const snapshot = (typeVersion: number) => ({ name: 'HTTP', typeVersion, parameters: {} });

describe('history.store revertCommand', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it('moves the reverse command to the other stack, and back on redo', async () => {
		const store = useHistoryStore();
		const reverseOfReverse = {} as unknown as Command;
		const reverse = {
			revert: vi.fn(),
			getReverseCommand: vi.fn().mockReturnValue(reverseOfReverse),
		} as unknown as Command;
		const command = {
			revert: vi.fn(),
			getReverseCommand: vi.fn().mockReturnValue(reverse),
		} as unknown as Command;

		expect(await store.revertCommand(command, 'undo')).toBe(true);
		expect(store.redoStack).toEqual([reverse]);

		const redone = store.popUndoableToRedo() as Command;
		expect(await store.revertCommand(redone, 'redo')).toBe(true);
		expect(reverse.revert).toHaveBeenCalledOnce();
		expect(store.undoStack).toEqual([reverseOfReverse]);
		expect(store.redoStack).toEqual([]);
	});

	it.each([
		['undo', 'undoStack', 'redoStack'],
		['redo', 'redoStack', 'undoStack'],
	] as const)('keeps a skipped version change on the %s stack', async (from, kept, other) => {
		const store = useHistoryStore();
		const command = new ChangeNodeVersionCommand('n', snapshot(1), snapshot(2), [], [], 1);
		// No listener is bound, so the revert is skipped.

		expect(await store.revertCommand(command, from)).toBe(false);
		expect(store[kept]).toEqual([command]);
		expect(store[other]).toEqual([]);
	});

	it.each(['undo', 'redo'] as const)(
		'drops a %s version change whose node is gone or on another version',
		async (from) => {
			const store = useHistoryStore();
			const command = new ChangeNodeVersionCommand('n', snapshot(1), snapshot(2), [], [], 1);
			const onRevert = ({ onStale }: RevertChangeNodeVersionPayload) => onStale();
			historyBus.on('revertChangeNodeVersion', onRevert);

			try {
				expect(await store.revertCommand(command, from)).toBe(false);
			} finally {
				historyBus.off('revertChangeNodeVersion', onRevert);
			}
			expect(store.undoStack).toEqual([]);
			expect(store.redoStack).toEqual([]);
		},
	);
});
