import { describe, it, expect, vi, beforeEach } from 'vitest';
import { shallowRef } from 'vue';
import { TRIMMED_TASK_DATA_CONNECTIONS_KEY } from 'n8n-workflow';
import type { INodeExecutionData } from 'n8n-workflow';
import type { INodeUi } from '@/Interface';
import { MODAL_CONFIRM, MODAL_CANCEL, VIEWS } from '@/app/constants';
import { DEBUG_PAYWALL_MODAL_KEY } from '../executions.constants';
import { useExecutionDebugging } from './useExecutionDebugging';

const mocks = vi.hoisted(() => ({
	routerPush: vi.fn(),
	confirm: vi.fn(),
	showToast: vi.fn(),
	track: vi.fn(),
	getExecution: vi.fn(),
	fetchExecutionDataById: vi.fn(),
	isSimulatedNodeOutput: vi.fn(),
	confirmAdoption: vi.fn(),
	markStateDirty: vi.fn(),
	openModalWithData: vi.fn(),
	closeModal: vi.fn(),
	goToUpgrade: vi.fn(),
	setWorkflowExecutionData: vi.fn(),
	setIsInDebugMode: vi.fn(),
	useWorkflowExecutionStateStore: vi.fn(),
	enterpriseFeatures: { debugInEditor: true } as Record<string, boolean>,
	documentStore: null as unknown,
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({ push: mocks.routerPush }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, opts?: { interpolate?: Record<string, string> }) =>
			opts?.interpolate ? `${key}:${JSON.stringify(opts.interpolate)}` : key,
	}),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: mocks.confirm }),
}));

vi.mock('@/app/composables/useAiSimulatedDataGuard', () => ({
	useAiSimulatedDataGuard: () => ({
		isSimulatedNodeOutput: mocks.isSimulatedNodeOutput,
		confirmAdoption: mocks.confirmAdoption,
	}),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showToast: mocks.showToast }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mocks.track }),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ instanceId: 'instance-1' }),
}));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({ isEnterpriseFeatureEnabled: mocks.enterpriseFeatures }),
}));

vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({
		markStateDirty: mocks.markStateDirty,
		openModalWithData: mocks.openModalWithData,
		closeModal: mocks.closeModal,
	}),
}));

vi.mock('@/app/stores/workflows.store', () => ({
	useWorkflowsStore: () => ({
		workflowId: 'wf-1',
		getExecution: mocks.getExecution,
		fetchExecutionDataById: mocks.fetchExecutionDataById,
	}),
}));

vi.mock('@/app/stores/workflowExecutionState.store', () => ({
	useWorkflowExecutionStateStore: mocks.useWorkflowExecutionStateStore,
}));

vi.mock('@/app/stores/workflowDocument.store', () => ({
	createWorkflowDocumentId: (id: string) => `doc-${id}`,
	injectWorkflowDocumentStore: () => mocks.documentStore,
}));

vi.mock('@/app/composables/usePageRedirectionHelper', () => ({
	usePageRedirectionHelper: () => ({ goToUpgrade: mocks.goToUpgrade }),
}));

type DocumentStoreOptions = {
	nodes: string[];
	parents?: Record<string, string[]>;
	pinned?: string[];
};

function createDocumentStore({ nodes, parents = {}, pinned = [] }: DocumentStoreOptions) {
	const store = {
		workflowId: 'wf-1',
		documentId: 'doc-wf-1',
		allNodes: nodes.map((name) => ({ name }) as INodeUi),
		pinnedDataByNodeName: Object.fromEntries(pinned.map((name) => [name, [{ json: {} }]])),
		getParentNodes: vi.fn((name: string) => parents[name] ?? []),
		unpinNodeData: vi.fn(),
		pinNodeData: vi.fn(),
		clearPinnedDataTimestamps: vi.fn(),
		resetAllNodesIssues: vi.fn(),
	};
	mocks.documentStore = shallowRef(store);
	return store;
}

function items(...values: Array<Record<string, unknown>>): INodeExecutionData[] {
	return values.map((json) => ({ json }) as INodeExecutionData);
}

function createExecution(
	runData: Record<string, INodeExecutionData[][]>,
	extra: { pinData?: Record<string, unknown>; redactionInfo?: unknown } = {},
) {
	return {
		id: 'exec-1',
		status: 'success',
		data: {
			redactionInfo: extra.redactionInfo,
			resultData: {
				pinData: extra.pinData,
				runData: Object.fromEntries(
					Object.entries(runData).map(([name, main]) => [name, [{ data: { main } }]]),
				),
			},
		},
	};
}

describe('useExecutionDebugging', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.enterpriseFeatures.debugInEditor = true;
		mocks.isSimulatedNodeOutput.mockReturnValue(false);
		mocks.useWorkflowExecutionStateStore.mockReturnValue({
			setWorkflowExecutionData: mocks.setWorkflowExecutionData,
			setIsInDebugMode: mocks.setIsInDebugMode,
		});
	});

	describe('applyExecutionData', () => {
		it('pins the first non-empty output of each root node and sets the execution data', async () => {
			const store = createDocumentStore({
				nodes: ['Trigger', 'Set'],
				parents: { Set: ['Trigger'] },
			});
			const triggerOutput = items({ a: 1 });
			const execution = createExecution({
				Trigger: [[], triggerOutput],
				Set: [items({ b: 2 })],
			});
			mocks.getExecution.mockResolvedValue(execution);

			await useExecutionDebugging().applyExecutionData('exec-1');

			expect(store.resetAllNodesIssues).toHaveBeenCalled();
			expect(mocks.useWorkflowExecutionStateStore).toHaveBeenCalledWith('doc-wf-1');
			expect(mocks.setWorkflowExecutionData).toHaveBeenCalledWith(execution);
			expect(store.pinNodeData).toHaveBeenCalledTimes(1);
			expect(store.pinNodeData).toHaveBeenCalledWith('Trigger', triggerOutput);
			expect(store.clearPinnedDataTimestamps).toHaveBeenCalledWith('Trigger');
			expect(mocks.markStateDirty).toHaveBeenCalled();
			expect(mocks.showToast).toHaveBeenCalledTimes(1);
			expect(mocks.showToast).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'nodeView.showMessage.debug.title', type: 'info' }),
			);
			expect(mocks.track).toHaveBeenCalledWith('User clicked debug execution button', {
				instance_id: 'instance-1',
				exec_status: 'success',
				override_pinned_data: true,
				all_exec_data_imported: true,
			});
		});

		it('does nothing when the execution has no result data', async () => {
			const store = createDocumentStore({ nodes: ['Trigger'] });
			mocks.getExecution.mockResolvedValue(undefined);

			await useExecutionDebugging().applyExecutionData('exec-1');

			expect(store.resetAllNodesIssues).not.toHaveBeenCalled();
			expect(mocks.showToast).not.toHaveBeenCalled();
			expect(mocks.track).not.toHaveBeenCalled();
		});

		it('does not pin trimmed placeholder output and does not mark the state dirty', async () => {
			const store = createDocumentStore({ nodes: ['Trigger'] });
			mocks.getExecution.mockResolvedValue(
				createExecution({ Trigger: [items({ [TRIMMED_TASK_DATA_CONNECTIONS_KEY]: true })] }),
			);

			await useExecutionDebugging().applyExecutionData('exec-1');

			expect(store.pinNodeData).not.toHaveBeenCalled();
			expect(mocks.markStateDirty).not.toHaveBeenCalled();
			expect(mocks.track).toHaveBeenCalledWith(
				'User clicked debug execution button',
				expect.objectContaining({ override_pinned_data: false }),
			);
		});

		it('warns about execution nodes that are missing from the workflow', async () => {
			createDocumentStore({ nodes: ['Trigger'] });
			mocks.getExecution.mockResolvedValue(
				createExecution({
					Trigger: [items({ a: 1 })],
					Deleted1: [items({})],
					Deleted2: [items({})],
				}),
			);

			await useExecutionDebugging().applyExecutionData('exec-1');

			expect(mocks.showToast).toHaveBeenCalledWith({
				title: 'nodeView.showMessage.debug.missingNodes.title',
				message: `nodeView.showMessage.debug.missingNodes.content:${JSON.stringify({
					nodeNames: 'Deleted1, Deleted2',
				})}`,
				type: 'warning',
			});
			expect(mocks.track).toHaveBeenCalledWith(
				'User clicked debug execution button',
				expect.objectContaining({ all_exec_data_imported: false }),
			);
		});

		describe('when workflow nodes are already pinned', () => {
			it('unpins the matching nodes after the user confirms', async () => {
				const store = createDocumentStore({
					nodes: ['Trigger', 'Set'],
					parents: { Set: ['Trigger'] },
					pinned: ['Trigger', 'Set', 'Unrelated'],
				});
				mocks.getExecution.mockResolvedValue(
					createExecution({ Trigger: [items({ a: 1 })] }, { pinData: { Set: [] } }),
				);
				mocks.confirm.mockResolvedValue(MODAL_CONFIRM);

				await useExecutionDebugging().applyExecutionData('exec-1');

				expect(mocks.confirm).toHaveBeenCalledTimes(1);
				expect(store.unpinNodeData).toHaveBeenCalledTimes(2);
				expect(store.unpinNodeData).toHaveBeenCalledWith('Trigger');
				expect(store.unpinNodeData).toHaveBeenCalledWith('Set');
				expect(store.pinNodeData).toHaveBeenCalledWith('Trigger', expect.any(Array));
				expect(mocks.markStateDirty).toHaveBeenCalled();
			});

			it('marks the state dirty after unpinning even when nothing new is pinned', async () => {
				const store = createDocumentStore({ nodes: ['Trigger'], pinned: ['Trigger'] });
				mocks.getExecution.mockResolvedValue(createExecution({ Trigger: [[]] }));
				mocks.confirm.mockResolvedValue(MODAL_CONFIRM);

				await useExecutionDebugging().applyExecutionData('exec-1');

				expect(store.unpinNodeData).toHaveBeenCalledWith('Trigger');
				expect(store.pinNodeData).not.toHaveBeenCalled();
				expect(mocks.markStateDirty).toHaveBeenCalled();
			});

			it('redirects to the execution preview and changes nothing when the user cancels', async () => {
				const store = createDocumentStore({ nodes: ['Trigger'], pinned: ['Trigger'] });
				mocks.getExecution.mockResolvedValue(createExecution({ Trigger: [items({ a: 1 })] }));
				mocks.confirm.mockResolvedValue(MODAL_CANCEL);

				await useExecutionDebugging().applyExecutionData('exec-1');

				expect(mocks.routerPush).toHaveBeenCalledWith({
					name: VIEWS.EXECUTION_PREVIEW,
					params: { workflowId: 'wf-1', executionId: 'exec-1' },
				});
				expect(store.unpinNodeData).not.toHaveBeenCalled();
				expect(store.resetAllNodesIssues).not.toHaveBeenCalled();
				expect(store.pinNodeData).not.toHaveBeenCalled();
				expect(mocks.track).not.toHaveBeenCalled();
			});
		});

		describe('when the execution data is redacted', () => {
			it('redirects to the preview with a warning when the user cannot reveal it', async () => {
				const store = createDocumentStore({ nodes: ['Trigger'] });
				mocks.getExecution.mockResolvedValue(
					createExecution(
						{ Trigger: [items({})] },
						{ redactionInfo: { isRedacted: true, canReveal: false } },
					),
				);

				await useExecutionDebugging().applyExecutionData('exec-1');

				expect(mocks.showToast).toHaveBeenCalledWith(
					expect.objectContaining({
						title: 'nodeView.showMessage.debug.redacted.title',
						type: 'warning',
					}),
				);
				expect(mocks.routerPush).toHaveBeenCalledWith({
					name: VIEWS.EXECUTION_PREVIEW,
					params: { workflowId: 'wf-1', executionId: 'exec-1' },
				});
				expect(mocks.fetchExecutionDataById).not.toHaveBeenCalled();
				expect(store.pinNodeData).not.toHaveBeenCalled();
			});

			it('uses the unredacted execution when the user can reveal it', async () => {
				const store = createDocumentStore({ nodes: ['Trigger'] });
				mocks.getExecution.mockResolvedValue(
					createExecution(
						{ Trigger: [items({})] },
						{ redactionInfo: { isRedacted: true, canReveal: true } },
					),
				);
				const realOutput = items({ secret: 'value' });
				const unredacted = createExecution({ Trigger: [realOutput] });
				mocks.fetchExecutionDataById.mockResolvedValue(unredacted);

				await useExecutionDebugging().applyExecutionData('exec-1');

				expect(mocks.fetchExecutionDataById).toHaveBeenCalledWith('exec-1', {
					redactExecutionData: false,
				});
				expect(mocks.setWorkflowExecutionData).toHaveBeenCalledWith(unredacted);
				expect(store.pinNodeData).toHaveBeenCalledWith('Trigger', realOutput);
			});

			it('keeps the original execution when the unredacted fetch returns no data', async () => {
				createDocumentStore({ nodes: ['Trigger'] });
				const execution = createExecution(
					{ Trigger: [items({})] },
					{ redactionInfo: { isRedacted: true, canReveal: true } },
				);
				mocks.getExecution.mockResolvedValue(execution);
				mocks.fetchExecutionDataById.mockResolvedValue(undefined);

				await useExecutionDebugging().applyExecutionData('exec-1');

				expect(mocks.setWorkflowExecutionData).toHaveBeenCalledWith(execution);
			});
		});

		describe('when root nodes have AI-simulated output', () => {
			it('skips simulated nodes when the user declines adoption', async () => {
				const store = createDocumentStore({ nodes: ['Simulated', 'Real'] });
				mocks.getExecution.mockResolvedValue(
					createExecution({ Simulated: [items({ fake: 1 })], Real: [items({ real: 1 })] }),
				);
				mocks.isSimulatedNodeOutput.mockImplementation(
					(_executionId: string, nodeName: string) => nodeName === 'Simulated',
				);
				mocks.confirmAdoption.mockResolvedValue(false);

				await useExecutionDebugging().applyExecutionData('exec-1');

				expect(mocks.confirmAdoption).toHaveBeenCalledTimes(1);
				expect(store.pinNodeData).toHaveBeenCalledTimes(1);
				expect(store.pinNodeData).toHaveBeenCalledWith('Real', expect.any(Array));
			});

			it('pins simulated nodes when the user confirms adoption', async () => {
				const store = createDocumentStore({ nodes: ['Simulated'] });
				mocks.getExecution.mockResolvedValue(createExecution({ Simulated: [items({ fake: 1 })] }));
				mocks.isSimulatedNodeOutput.mockReturnValue(true);
				mocks.confirmAdoption.mockResolvedValue(true);

				await useExecutionDebugging().applyExecutionData('exec-1');

				expect(store.pinNodeData).toHaveBeenCalledWith('Simulated', expect.any(Array));
			});

			it('does not ask for adoption when no root node is simulated', async () => {
				createDocumentStore({ nodes: ['Trigger'] });
				mocks.getExecution.mockResolvedValue(createExecution({ Trigger: [items({ a: 1 })] }));

				await useExecutionDebugging().applyExecutionData('exec-1');

				expect(mocks.confirmAdoption).not.toHaveBeenCalled();
			});
		});
	});

	describe('handleDebugLinkClick', () => {
		it('turns off debug mode for the current workflow when debug is enabled', () => {
			createDocumentStore({ nodes: [] });
			const event = new Event('click');
			const preventDefault = vi.spyOn(event, 'preventDefault');

			useExecutionDebugging().handleDebugLinkClick(event);

			expect(mocks.useWorkflowExecutionStateStore).toHaveBeenCalledWith('doc-wf-1');
			expect(mocks.setIsInDebugMode).toHaveBeenCalledWith(false);
			expect(preventDefault).not.toHaveBeenCalled();
			expect(mocks.openModalWithData).not.toHaveBeenCalled();
		});

		it('opens the paywall modal and stops the event when debug is not licensed', () => {
			createDocumentStore({ nodes: [] });
			mocks.enterpriseFeatures.debugInEditor = false;
			const event = new Event('click');
			const preventDefault = vi.spyOn(event, 'preventDefault');
			const stopPropagation = vi.spyOn(event, 'stopPropagation');

			useExecutionDebugging().handleDebugLinkClick(event);

			expect(preventDefault).toHaveBeenCalled();
			expect(stopPropagation).toHaveBeenCalled();
			expect(mocks.setIsInDebugMode).not.toHaveBeenCalled();
			expect(mocks.openModalWithData).toHaveBeenCalledWith({
				name: DEBUG_PAYWALL_MODAL_KEY,
				data: {
					title: 'executionsList.debug.paywall.title',
					footerButtonAction: expect.any(Function),
				},
			});

			const { footerButtonAction } = mocks.openModalWithData.mock.calls[0][0].data;
			footerButtonAction();

			expect(mocks.closeModal).toHaveBeenCalledWith(DEBUG_PAYWALL_MODAL_KEY);
			expect(mocks.goToUpgrade).toHaveBeenCalledWith('debug', 'upgrade-debug');
		});
	});
});
