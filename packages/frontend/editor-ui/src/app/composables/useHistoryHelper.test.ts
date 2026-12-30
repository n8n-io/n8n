import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MAIN_HEADER_TABS } from '@/app/constants';
import { render, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';
import { useHistoryHelper } from './useHistoryHelper';
import { defineComponent, ref, type PropType } from 'vue';
import type { RouteLocationNormalizedLoaded } from 'vue-router';
import { mock } from 'vitest-mock-extended';
import { Command, BulkCommand, ChangeNodeVersionCommand, historyBus } from '@/app/models/history';
import type { RevertChangeNodeVersionPayload } from '@/app/models/history';
import { useHistoryStore } from '@/app/stores/history.store';

const markStateDirtyMock = vi.fn();

const uiStoreMock = {
	isAnyModalOpen: false,
	markStateDirty: markStateDirtyMock,
};

const telemetryTrackMock = vi.fn();

const mockNdvStoreValue = {
	activeNodeName: null,
	activeNode: {},
	isNDVOpen: false,
};

vi.mock('@/features/ndv/shared/ndv.store', () => ({
	useNDVStore: () => mockNdvStoreValue,
	injectNDVStore: () => ({ value: mockNdvStoreValue }),
}));

vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => uiStoreMock,
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({
		track: telemetryTrackMock,
	}),
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({}),
	RouterLink: vi.fn(),
}));

const TestComponent = defineComponent({
	props: {
		route: {
			type: Object as PropType<RouteLocationNormalizedLoaded>,
			required: true,
		},
	},
	setup(props) {
		useHistoryHelper(
			props.route,
			ref('wf@latest') as unknown as Parameters<typeof useHistoryHelper>[1],
		);
		return {};
	},
	template: '<div />',
});

const workflowRoute = mock<RouteLocationNormalizedLoaded>({
	name: MAIN_HEADER_TABS.WORKFLOW,
	meta: { nodeView: true },
});

const mockCommand = () => {
	const command = mock<Command>();
	command.revert.mockResolvedValue(undefined);
	command.getReverseCommand.mockReturnValue(mock<Command>());
	// Make instanceof Command return true
	Object.setPrototypeOf(command, Command.prototype);
	return command;
};

describe('useHistoryHelper', () => {
	let historyStore: ReturnType<typeof useHistoryStore>;

	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createPinia());
		historyStore = useHistoryStore();
	});

	describe('keyboard shortcuts', () => {
		it('should call undo when Ctrl+Z is pressed', async () => {
			const pop = vi.spyOn(historyStore, 'popUndoableToUndo');
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}z');
			await userEvent.keyboard('{Control>}z');

			expect(pop).toHaveBeenCalledTimes(2);
		});

		it('should call redo when Ctrl+Shift+Z is pressed', async () => {
			const pop = vi.spyOn(historyStore, 'popUndoableToRedo');
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}{Shift>}z');
			await userEvent.keyboard('{Control>}{Shift>}z');

			expect(pop).toHaveBeenCalledTimes(2);
		});

		it('should not call undo when Ctrl+Z if not on NodeView', async () => {
			const pop = vi.spyOn(historyStore, 'popUndoableToUndo');
			render(TestComponent, { props: { route: {} as RouteLocationNormalizedLoaded } });

			await userEvent.keyboard('{Control>}z');
			await userEvent.keyboard('{Control>}z');

			expect(pop).toHaveBeenCalledTimes(0);
		});

		describe('when another element takes the shortcut', () => {
			const elements: HTMLElement[] = [];
			const addElement = (tag: string, className = '') => {
				const element = document.createElement(tag);
				element.className = className;
				document.body.append(element);
				elements.push(element);
				return element;
			};

			afterEach(() => {
				mockNdvStoreValue.isNDVOpen = false;
				uiStoreMock.isAnyModalOpen = false;
				elements.splice(0).forEach((element) => element.remove());
			});

			async function pressUndoAndRedo() {
				await userEvent.keyboard('{Control>}z{/Control}');
				await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
			}

			it.each<[string, () => void, () => void]>([
				[
					'the NDV is open',
					() => (mockNdvStoreValue.isNDVOpen = true),
					() => (mockNdvStoreValue.isNDVOpen = false),
				],
				[
					'a modal is open',
					() => (uiStoreMock.isAnyModalOpen = true),
					() => (uiStoreMock.isAnyModalOpen = false),
				],
				[
					'a message dialog is open',
					() => addElement('div', 'el-overlay'),
					() => (elements[0].style.display = 'none'),
				],
				['a text input has the focus', () => addElement('input').focus(), () => elements[0].blur()],
			])('should not undo or redo while %s', async (_, start, end) => {
				const popUndo = vi.spyOn(historyStore, 'popUndoableToUndo');
				const popRedo = vi.spyOn(historyStore, 'popUndoableToRedo');
				render(TestComponent, { props: { route: workflowRoute } });

				start();
				await pressUndoAndRedo();
				expect(popUndo).not.toHaveBeenCalled();
				expect(popRedo).not.toHaveBeenCalled();

				end();
				await pressUndoAndRedo();
				expect(popUndo).toHaveBeenCalledOnce();
				expect(popRedo).toHaveBeenCalledOnce();
			});
		});
	});

	describe('undo', () => {
		it('should do nothing when no command is available', async () => {
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}z');

			expect(historyStore.redoStack).toEqual([]);
			expect(telemetryTrackMock).not.toHaveBeenCalled();
		});

		it('should revert a Command and push to redo stack', async () => {
			const command = mockCommand();
			historyStore.undoStack.push(command);
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}z');

			expect(command.revert).toHaveBeenCalled();
			expect(historyStore.undoStack).toEqual([]);
			expect(historyStore.redoStack).toEqual([command.getReverseCommand.mock.results[0].value]);
			expect(markStateDirtyMock).toHaveBeenCalled();
			expect(telemetryTrackMock).toHaveBeenCalledWith('User hit undo', expect.any(Object));
		});

		it('should revert a BulkCommand and push to redo stack', async () => {
			const subCommand = mockCommand();
			historyStore.undoStack.push(new BulkCommand([subCommand]));
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}z');

			expect(subCommand.revert).toHaveBeenCalled();
			expect(historyStore.redoStack).toEqual([expect.any(BulkCommand)]);
			expect(telemetryTrackMock).toHaveBeenCalledWith('User hit undo', expect.any(Object));
		});
	});

	describe('redo', () => {
		it('should do nothing when no command is available', async () => {
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}{Shift>}z');

			expect(historyStore.undoStack).toEqual([]);
			expect(telemetryTrackMock).not.toHaveBeenCalled();
		});

		it('should revert a Command and push to undo stack', async () => {
			const command = mockCommand();
			historyStore.redoStack.push(command);
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}{Shift>}z');

			expect(command.revert).toHaveBeenCalled();
			expect(historyStore.redoStack).toEqual([]);
			expect(historyStore.undoStack).toEqual([command.getReverseCommand.mock.results[0].value]);
			expect(markStateDirtyMock).toHaveBeenCalled();
			expect(telemetryTrackMock).toHaveBeenCalledWith('User hit redo', expect.any(Object));
		});

		it('should revert a BulkCommand and push to undo stack', async () => {
			const subCommand = mockCommand();
			historyStore.redoStack.push(new BulkCommand([subCommand]));
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}{Shift>}z');

			expect(subCommand.revert).toHaveBeenCalled();
			expect(historyStore.undoStack).toEqual([expect.any(BulkCommand)]);
			expect(telemetryTrackMock).toHaveBeenCalledWith('User hit redo', expect.any(Object));
		});
	});

	describe('node version change', () => {
		const payloads: RevertChangeNodeVersionPayload[] = [];
		const editedNode = {
			name: 'HTTP',
			typeVersion: 2,
			parameters: { url: 'https://edited.example' },
			credentials: { httpBasicAuth: { id: 'c2', name: 'Other' } },
		};
		const onRevert = (payload: RevertChangeNodeVersionPayload) => {
			payloads.push(payload);
			payload.onBeforeRevert(editedNode, []);
		};
		const before = { name: 'HTTP', typeVersion: 1, parameters: { url: 'https://n8n.io' } };
		const after = { name: 'HTTP', typeVersion: 2, parameters: { url: 'https://n8n.io' } };

		beforeEach(() => {
			payloads.length = 0;
			historyBus.on('revertChangeNodeVersion', onRevert);
		});

		afterEach(() => {
			historyBus.off('revertChangeNodeVersion', onRevert);
		});

		it('redoes to the node state that the undo replaced', async () => {
			historyStore.undoStack.push(new ChangeNodeVersionCommand('node-1', before, after, [], [], 1));
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}z');
			await waitFor(() => expect(historyStore.redoStack).toHaveLength(1));
			await userEvent.keyboard('{Control>}{Shift>}z');
			await waitFor(() => expect(historyStore.undoStack).toHaveLength(1));

			expect(payloads).toHaveLength(2);
			expect(payloads[0]).toMatchObject({ restoreTo: before, fromVersion: 2 });
			expect(payloads[1]).toMatchObject({ restoreTo: editedNode, fromVersion: 1 });
			expect(historyStore.redoStack).toEqual([]);
		});

		it('keeps the undo entry and the dirty state when the revert is skipped', async () => {
			historyBus.off('revertChangeNodeVersion', onRevert);
			const command = new ChangeNodeVersionCommand('node-1', before, after, [], [], 1);
			historyStore.undoStack.push(command);
			render(TestComponent, { props: { route: workflowRoute } });

			await userEvent.keyboard('{Control>}z');

			expect(historyStore.undoStack).toEqual([command]);
			expect(historyStore.redoStack).toEqual([]);
			expect(markStateDirtyMock).not.toHaveBeenCalled();
		});

		it('drops the entry when the node is on another version, so the next undo reaches older entries', async () => {
			historyBus.off('revertChangeNodeVersion', onRevert);
			const onStale = ({ onStale }: RevertChangeNodeVersionPayload) => onStale();
			historyBus.on('revertChangeNodeVersion', onStale);
			const older = mockCommand();
			historyStore.undoStack.push(older);
			historyStore.undoStack.push(new ChangeNodeVersionCommand('node-1', before, after, [], [], 1));
			render(TestComponent, { props: { route: workflowRoute } });

			try {
				await userEvent.keyboard('{Control>}z');
				await userEvent.keyboard('{Control>}z');
			} finally {
				historyBus.off('revertChangeNodeVersion', onStale);
			}

			expect(older.revert).toHaveBeenCalledOnce();
			expect(historyStore.undoStack).toEqual([]);
			expect(historyStore.redoStack).toEqual([older.getReverseCommand.mock.results[0].value]);
		});
	});
});
