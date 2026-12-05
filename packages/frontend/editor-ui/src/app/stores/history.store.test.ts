import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeNodeVersionCommand, Command } from '@/app/models/history';
import { useHistoryStore } from './history.store';

const snapshot = (typeVersion: number) => ({ name: 'HTTP', typeVersion, parameters: {} });

describe('history.store revertCommand', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it('moves the reverse command to the other stack', async () => {
		const store = useHistoryStore();
		const reverse = {} as unknown as Command;
		const command = {
			revert: vi.fn(),
			getReverseCommand: vi.fn().mockReturnValue(reverse),
		} as unknown as Command;

		expect(await store.revertCommand(command, 'undo')).toBe(true);
		expect(store.redoStack).toEqual([reverse]);

		expect(await store.revertCommand(command, 'redo')).toBe(true);
		expect(store.undoStack).toEqual([reverse]);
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
});
