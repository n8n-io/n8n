import { createPinia, setActivePinia } from 'pinia';
import type { INodeExecutionData, ITaskData } from 'n8n-workflow';
import { TRIMMED_TASK_DATA_CONNECTIONS_KEY } from 'n8n-workflow';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import { useExecutionDebugging } from './useExecutionDebugging';
import { DEBUG_PAYWALL_MODAL_KEY } from '../executions.constants';
import { MODAL_CANCEL, MODAL_CONFIRM, VIEWS } from '@/app/constants';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { useAiSimulatedExecutionsStore } from '@/app/stores/aiSimulatedExecutions.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	createMockEnterpriseSettings,
	createTestNode,
	createTestWorkflowExecutionResponse,
} from '@/__tests__/mocks';

const { routerPush, confirm, showToast, track, goToUpgrade } = vi.hoisted(() => ({
	routerPush: vi.fn(),
	confirm: vi.fn(),
	showToast: vi.fn(),
	track: vi.fn(),
	goToUpgrade: vi.fn(),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRouter: () => ({ push: routerPush }),
}));
vi.mock('@/app/composables/useMessage', () => ({ useMessage: () => ({ confirm }) }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));
vi.mock('@/app/composables/usePageRedirectionHelper', () => ({
	usePageRedirectionHelper: () => ({ goToUpgrade }),
}));
vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key}:${Object.values(options.interpolate).join('|')}` : key,
	}),
}));

const WORKFLOW_ID = 'wf-1';
const EXECUTION_ID = 'exec-1';
const DOCUMENT_ID = createWorkflowDocumentId(WORKFLOW_ID);

function taskData(items: INodeExecutionData[]): ITaskData[] {
	return [
		{
			startTime: 0,
			executionTime: 1,
			executionIndex: 0,
			source: [],
			data: { main: [[], items] },
		},
	];
}

function execution(
	runData: Record<string, ITaskData[]>,
	overrides: Partial<IExecutionResponse> = {},
): IExecutionResponse {
	return createTestWorkflowExecutionResponse({
		id: EXECUTION_ID,
		status: 'success',
		data: {
			version: 1,
			startData: {},
			resultData: { runData },
			executionData: undefined,
		} as unknown as IExecutionResponse['data'],
		...overrides,
	});
}

/** Workflow: Trigger -> Set. Only Trigger has no parent. */
function setUpWorkflow() {
	useWorkflowsStore().setWorkflowId(WORKFLOW_ID);
	const documentStore = useWorkflowDocumentStore(DOCUMENT_ID);
	documentStore.setNodes([
		createTestNode({ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' }),
		createTestNode({ name: 'Set' }),
	]);
	documentStore.setConnections({
		Trigger: { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
	});
	return documentStore;
}

describe('useExecutionDebugging', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useRootStore().setInstanceId('instance-1');
	});

	describe('applyExecutionData', () => {
		it('pins the first non-empty output of root nodes and reports missing nodes', async () => {
			const documentStore = setUpWorkflow();
			vi.spyOn(useWorkflowsStore(), 'getExecution').mockResolvedValue(
				execution({
					Trigger: taskData([{ json: { a: 1 } }]),
					Set: taskData([{ json: { b: 2 } }]),
					Removed: taskData([{ json: { c: 3 } }]),
				}),
			);

			await useExecutionDebugging().applyExecutionData(EXECUTION_ID);

			expect(documentStore.pinnedDataByNodeName).toEqual({ Trigger: [{ json: { a: 1 } }] });
			expect(useWorkflowExecutionStateStore(DOCUMENT_ID).displayedExecutionId).toBe(EXECUTION_ID);
			expect(useUIStore().stateIsDirty).toBe(true);
			expect(confirm).not.toHaveBeenCalled();
			expect(showToast.mock.calls).toEqual([
				[
					{
						title: 'nodeView.showMessage.debug.title',
						message: 'nodeView.showMessage.debug.content',
						type: 'info',
					},
				],
				[
					{
						title: 'nodeView.showMessage.debug.missingNodes.title',
						message: 'nodeView.showMessage.debug.missingNodes.content:Removed',
						type: 'warning',
					},
				],
			]);
			expect(track).toHaveBeenCalledWith('User clicked debug execution button', {
				instance_id: 'instance-1',
				exec_status: 'success',
				override_pinned_data: true,
				all_exec_data_imported: false,
			});
		});

		it('does nothing when the execution has no result data', async () => {
			const documentStore = setUpWorkflow();
			vi.spyOn(useWorkflowsStore(), 'getExecution').mockResolvedValue(undefined);

			await useExecutionDebugging().applyExecutionData(EXECUTION_ID);

			expect(documentStore.pinnedDataByNodeName).toEqual({});
			expect(useWorkflowExecutionStateStore(DOCUMENT_ID).displayedExecutionId).toBeUndefined();
			expect(showToast).not.toHaveBeenCalled();
			expect(track).not.toHaveBeenCalled();
		});

		it('does not pin a trimmed placeholder and does not mark the state dirty', async () => {
			const documentStore = setUpWorkflow();
			vi.spyOn(useWorkflowsStore(), 'getExecution').mockResolvedValue(
				execution({
					Trigger: taskData([{ json: { [TRIMMED_TASK_DATA_CONNECTIONS_KEY]: true } }]),
				}),
			);

			await useExecutionDebugging().applyExecutionData(EXECUTION_ID);

			expect(documentStore.pinnedDataByNodeName).toEqual({});
			expect(useUIStore().stateIsDirty).toBe(false);
			expect(track).toHaveBeenCalledWith('User clicked debug execution button', {
				instance_id: 'instance-1',
				exec_status: 'success',
				override_pinned_data: false,
				all_exec_data_imported: true,
			});
		});

		it('replaces pinned data of matching nodes when the user confirms', async () => {
			const documentStore = setUpWorkflow();
			documentStore.pinNodeData('Trigger', [{ json: { old: true } }]);
			documentStore.pinNodeData('Set', [{ json: { kept: true } }]);
			confirm.mockResolvedValue(MODAL_CONFIRM);
			vi.spyOn(useWorkflowsStore(), 'getExecution').mockResolvedValue(
				execution({ Trigger: taskData([{ json: { a: 1 } }]) }),
			);

			await useExecutionDebugging().applyExecutionData(EXECUTION_ID);

			expect(confirm).toHaveBeenCalledWith(
				expect.anything(),
				'nodeView.confirmMessage.debug.headline',
				expect.objectContaining({ customClass: 'matching-pinned-nodes-confirmation' }),
			);
			expect(documentStore.pinnedDataByNodeName).toEqual({
				Trigger: [{ json: { a: 1 } }],
				Set: [{ json: { kept: true } }],
			});
			expect(routerPush).not.toHaveBeenCalled();
		});

		it('keeps pinned data and opens the execution preview when the user cancels', async () => {
			const documentStore = setUpWorkflow();
			documentStore.pinNodeData('Trigger', [{ json: { old: true } }]);
			confirm.mockResolvedValue(MODAL_CANCEL);
			vi.spyOn(useWorkflowsStore(), 'getExecution').mockResolvedValue(
				execution({ Trigger: taskData([{ json: { a: 1 } }]) }),
			);

			await useExecutionDebugging().applyExecutionData(EXECUTION_ID);

			expect(documentStore.pinnedDataByNodeName).toEqual({ Trigger: [{ json: { old: true } }] });
			expect(routerPush).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: WORKFLOW_ID, executionId: EXECUTION_ID },
			});
			expect(useWorkflowExecutionStateStore(DOCUMENT_ID).displayedExecutionId).toBeUndefined();
			expect(showToast).not.toHaveBeenCalled();
			expect(track).not.toHaveBeenCalled();
		});

		it.each([
			{ answer: MODAL_CONFIRM, expected: { Trigger: [{ json: { simulated: true } }] } },
			{ answer: MODAL_CANCEL, expected: {} },
		])(
			'pins AI-simulated output only when the user accepts it ($answer)',
			async ({ answer, expected }) => {
				const documentStore = setUpWorkflow();
				useAiSimulatedExecutionsStore().markSimulatedNodes(EXECUTION_ID, ['Trigger']);
				confirm.mockResolvedValue(answer);
				vi.spyOn(useWorkflowsStore(), 'getExecution').mockResolvedValue(
					execution({ Trigger: taskData([{ json: { simulated: true } }]) }),
				);

				await useExecutionDebugging().applyExecutionData(EXECUTION_ID);

				expect(confirm).toHaveBeenCalledWith(
					'ndv.pinData.aiSimulated.confirm.description',
					'ndv.pinData.aiSimulated.confirm.title',
					expect.anything(),
				);
				expect(documentStore.pinnedDataByNodeName).toEqual(expected);
			},
		);

		it('opens the preview with a warning when redacted data cannot be revealed', async () => {
			const documentStore = setUpWorkflow();
			const workflowsStore = useWorkflowsStore();
			const redacted = execution({ Trigger: taskData([{ json: {} }]) });
			redacted.data!.redactionInfo = { isRedacted: true, canReveal: false, reason: 'policy' };
			vi.spyOn(workflowsStore, 'getExecution').mockResolvedValue(redacted);
			const fetchUnredacted = vi.spyOn(workflowsStore, 'fetchExecutionDataById');

			await useExecutionDebugging().applyExecutionData(EXECUTION_ID);

			expect(fetchUnredacted).not.toHaveBeenCalled();
			expect(showToast.mock.calls).toEqual([
				[
					{
						title: 'nodeView.showMessage.debug.redacted.title',
						message: 'executionsList.debug.button.redacted.tooltip',
						type: 'warning',
					},
				],
			]);
			expect(routerPush).toHaveBeenCalledWith({
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: WORKFLOW_ID, executionId: EXECUTION_ID },
			});
			expect(documentStore.pinnedDataByNodeName).toEqual({});
		});

		it('pins the unredacted data when redacted data can be revealed', async () => {
			const documentStore = setUpWorkflow();
			const workflowsStore = useWorkflowsStore();
			const redacted = execution({ Trigger: taskData([{ json: {} }]) });
			redacted.data!.redactionInfo = { isRedacted: true, canReveal: true, reason: 'policy' };
			vi.spyOn(workflowsStore, 'getExecution').mockResolvedValue(redacted);
			const fetchUnredacted = vi
				.spyOn(workflowsStore, 'fetchExecutionDataById')
				.mockResolvedValue(execution({ Trigger: taskData([{ json: { secret: 'real' } }]) }));

			await useExecutionDebugging().applyExecutionData(EXECUTION_ID);

			expect(fetchUnredacted).toHaveBeenCalledWith(EXECUTION_ID, { redactExecutionData: false });
			expect(documentStore.pinnedDataByNodeName).toEqual({
				Trigger: [{ json: { secret: 'real' } }],
			});
		});
	});

	describe('handleDebugLinkClick', () => {
		it('opens the paywall and stops the event when debug is not licensed', () => {
			useWorkflowsStore().setWorkflowId(WORKFLOW_ID);
			useSettingsStore().settings.enterprise = createMockEnterpriseSettings({
				debugInEditor: false,
			});
			const uiStore = useUIStore();
			const event = new MouseEvent('click', { cancelable: true });
			const stopPropagation = vi.spyOn(event, 'stopPropagation');

			useExecutionDebugging().handleDebugLinkClick(event);

			expect(event.defaultPrevented).toBe(true);
			expect(stopPropagation).toHaveBeenCalled();
			expect(uiStore.isModalActiveById[DEBUG_PAYWALL_MODAL_KEY]).toBe(true);
			const data = uiStore.modalsById[DEBUG_PAYWALL_MODAL_KEY].data as {
				title: string;
				footerButtonAction: () => void;
			};
			expect(data.title).toBe('executionsList.debug.paywall.title');

			data.footerButtonAction();

			expect(uiStore.isModalActiveById[DEBUG_PAYWALL_MODAL_KEY]).toBe(false);
			expect(goToUpgrade).toHaveBeenCalledWith('debug', 'upgrade-debug');
		});

		it('leaves debug mode and lets the link navigate when debug is licensed', () => {
			useWorkflowsStore().setWorkflowId(WORKFLOW_ID);
			useSettingsStore().settings.enterprise = createMockEnterpriseSettings({
				debugInEditor: true,
			});
			const executionState = useWorkflowExecutionStateStore(DOCUMENT_ID);
			executionState.setIsInDebugMode(true);
			const event = new MouseEvent('click', { cancelable: true });

			useExecutionDebugging().handleDebugLinkClick(event);

			expect(event.defaultPrevented).toBe(false);
			expect(executionState.isInDebugMode).toBe(false);
			expect(useUIStore().isModalActiveById[DEBUG_PAYWALL_MODAL_KEY]).toBeFalsy();
		});
	});
});
