import { computed, reactive, ref, toValue } from 'vue';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { InstanceAiSetupItem } from '@n8n/api-types';
import { useWorkflowSetupItems } from '@/features/setupPanel/composables/useWorkflowSetupItems';
import { isAgentEditingWorkflow } from '../canvasPreview.utils';
import { useSetupPanelState, type SetupPanelThreadSource } from '../composables/useSetupPanelState';

vi.mock('@/features/setupPanel/composables/useWorkflowSetupItems', () => ({
	useWorkflowSetupItems: vi.fn(),
}));
vi.mock('../canvasPreview.utils', () => ({
	isAgentEditingWorkflow: vi.fn(),
}));

const WORKFLOW_ID = 'wf-1';

const eventItem: InstanceAiSetupItem = {
	id: `${WORKFLOW_ID}:credential:slackApi`,
	kind: 'credential',
	credentialType: 'slackApi',
};

const derivedItem: InstanceAiSetupItem = {
	id: `${WORKFLOW_ID}:parameters:Sheets`,
	kind: 'parameters',
	nodeName: 'Sheets',
	parameterNames: ['documentId'],
};

function createHarness(
	options: {
		workflowId?: string;
		agentEditing?: boolean;
		workflowAvailable?: boolean;
		hasWorkflowNodes?: boolean;
		eventItems?: InstanceAiSetupItem[];
		derivedItems?: InstanceAiSetupItem[];
	} = {},
) {
	const workflowId = 'workflowId' in options ? options.workflowId : WORKFLOW_ID;
	const {
		agentEditing = false,
		workflowAvailable = false,
		hasWorkflowNodes = true,
		eventItems = [eventItem],
		derivedItems = [derivedItem],
	} = options;
	const editing = ref(agentEditing);
	const available = ref(workflowAvailable);
	const derived = ref(derivedItems);
	const doneIds = ref(new Set<string>());
	const refreshing = ref(false);
	const refreshWorkflow = vi.fn().mockResolvedValue(undefined);

	vi.mocked(isAgentEditingWorkflow).mockImplementation(() => editing.value);
	vi.mocked(useWorkflowSetupItems).mockReturnValue({
		credentialsAvailable: computed(() => true),
		workflowNodes: computed(() => undefined),
		usedCredentials: ref([]),
		savedWorkflowChecksum: computed(() => undefined),
		isCheckingOAuthCredentials: computed(() => false),
		isWorkflowAvailable: computed(() => available.value),
		hasWorkflowNodes: computed(() => hasWorkflowNodes),
		workflowProjectId: computed(() => undefined),
		derivedItems: computed(() => derived.value),
		derivedCredentialItems: computed(() =>
			derived.value.filter((item) => item.kind === 'credential'),
		),
		isItemDone: (item: InstanceAiSetupItem) => doneIds.value.has(item.id),
		isCredentialConfigured: vi.fn().mockReturnValue(false),
		getUsableCredentialsByType: vi.fn().mockReturnValue([]),
		getUsableCredential: vi.fn(),
		isRefreshingWorkflow: refreshing,
		getNodeByName: vi.fn(),
		refreshWorkflow,
		refreshCredentials: vi.fn().mockResolvedValue(undefined),
	});

	const thread: SetupPanelThreadSource = reactive({
		// The editing check is mocked, so only the first-build check reads the turns.
		artifactTurns: [{ id: 'turn-1', role: 'assistant', isLive: false, toolCalls: [] }],
		setupItemsByWorkflowId: { [WORKFLOW_ID]: eventItems },
	});

	const state = useSetupPanelState({ thread, workflowId: () => workflowId });
	return { state, editing, available, doneIds, derived, refreshing, refreshWorkflow, thread };
}

describe('useSetupPanelState', () => {
	beforeEach(() => {
		vi.mocked(useWorkflowSetupItems).mockReset();
		vi.mocked(isAgentEditingWorkflow).mockReset();
	});

	it('uses agent events while the agent edits, then switches to the derivation', () => {
		const { state, editing } = createHarness({ agentEditing: true, workflowAvailable: true });

		expect(state.isAgentBuilding.value).toBe(true);
		expect(state.rowSource.value).toBe('events');
		expect(state.rows.value.map((row) => row.item)).toEqual([eventItem]);

		editing.value = false;

		expect(state.rowSource.value).toBe('derived');
		expect(state.rows.value.map((row) => row.item)).toEqual([derivedItem]);
	});

	it('keeps events as the row source while the workflow document is unavailable', () => {
		const { state } = createHarness({ agentEditing: false, workflowAvailable: false });

		expect(state.rowSource.value).toBe('events');
		expect(state.rows.value.map((row) => row.item)).toEqual([eventItem]);
	});

	it('keeps early requirements after restoring an empty workflow', () => {
		const { state, thread } = createHarness({
			workflowAvailable: true,
			hasWorkflowNodes: false,
			derivedItems: [],
		});
		thread.artifactTurns[0].toolCalls.push({
			toolCallId: 'setup',
			toolName: 'credentials',
			args: { action: 'setup' },
			isLoading: false,
			result: { success: true, preBuild: true, workflowId: WORKFLOW_ID },
		});
		expect(state.isAwaitingFirstBuild.value).toBe(true);
		expect(state.rowSource.value).toBe('events');
		expect(state.rows.value.map((row) => row.item)).toEqual([eventItem]);
		thread.artifactTurns[0].toolCalls.push({
			toolCallId: 'build',
			toolName: 'workflow_builder_build_workflow',
			args: {},
			isLoading: false,
			result: { success: true, workflowId: WORKFLOW_ID },
		});
		expect(state.rows.value).toEqual([]);
		expect(state.isAwaitingFirstBuild.value).toBe(false);
	});

	it('resolves event bindings and keeps the recipe as saved rows change', () => {
		const announcement: InstanceAiSetupItem = {
			...eventItem,
			reason: 'Send notifications',
			setupHint: {
				template: { headers: { Authorization: '{{api_key}}' } },
				placeholders: [{ name: 'api_key', title: 'API key' }],
			},
		};
		const savedItem: InstanceAiSetupItem = {
			...eventItem,
			nodeBindings: [{ nodeName: 'Slack' }],
		};
		const { state, editing, derived, doneIds } = createHarness({
			agentEditing: true,
			workflowAvailable: true,
			eventItems: [announcement],
			derivedItems: [savedItem],
		});
		expect(state.rows.value).toEqual([
			{
				item: { ...announcement, nodeBindings: [{ nodeName: 'Slack' }] },
				isDone: false,
			},
		]);
		expect(announcement.nodeBindings).toBeUndefined();

		derived.value = [{ ...savedItem, nodeBindings: [{ nodeName: 'New Slack' }] }];
		doneIds.value.add(savedItem.id);
		editing.value = false;
		expect(state.rows.value).toEqual([
			{
				item: { ...announcement, nodeBindings: [{ nodeName: 'New Slack' }] },
				isDone: true,
			},
		]);

		derived.value = [];
		expect(state.rows.value).toEqual([]);
	});

	it('keeps a recipe omitted from a later snapshot only while its workflow node remains', () => {
		const item: InstanceAiSetupItem = {
			id: `${WORKFLOW_ID}:credential:httpTemplatedCustomAuth:Fetch notes`,
			kind: 'credential',
			credentialType: 'httpTemplatedCustomAuth',
			nodeBindings: [{ nodeName: 'Fetch notes' }],
		};
		const setupHint = {
			template: { headers: { Authorization: 'Bearer {{api_key}}' } },
			placeholders: [{ name: 'api_key', title: 'API key' }],
			suggestedName: 'Notes service',
		};
		const { state, thread, derived } = createHarness({
			agentEditing: true,
			workflowAvailable: true,
			eventItems: [{ ...item, setupHint }],
			derivedItems: [item],
		});
		thread.setupItemsByWorkflowId[WORKFLOW_ID] = [item];
		expect(state.rows.value[0].item).toMatchObject({ setupHint });
		thread.setupItemsByWorkflowId[WORKFLOW_ID] = [];
		expect(state.rows.value[0].item).toMatchObject({ setupHint });
		derived.value = [];
		expect(state.rows.value).toEqual([]);
	});

	it('does not share a generic credential recipe or binding with another node', () => {
		const announcement: InstanceAiSetupItem = {
			id: `${WORKFLOW_ID}:credential:httpTemplatedCustomAuth:First service`,
			kind: 'credential',
			credentialType: 'httpTemplatedCustomAuth',
			setupHint: { template: {}, placeholders: [], suggestedName: 'First service' },
		};
		const otherService: InstanceAiSetupItem = {
			id: `${WORKFLOW_ID}:credential:httpTemplatedCustomAuth:Second service`,
			kind: 'credential',
			credentialType: 'httpTemplatedCustomAuth',
			nodeBindings: [{ nodeName: 'Second service' }],
		};
		const { state, editing } = createHarness({
			agentEditing: true,
			workflowAvailable: true,
			eventItems: [announcement],
			derivedItems: [otherService],
		});
		expect(state.rows.value[0].item).toEqual(announcement);
		editing.value = false;
		expect(state.rows.value[0].item).toEqual(otherService);
	});

	it('does not reuse a recipe when the credential type changes', () => {
		const announcement: InstanceAiSetupItem = {
			...eventItem,
			setupHint: { template: {}, placeholders: [] },
		};
		const savedItem: InstanceAiSetupItem = { ...eventItem, credentialType: 'notionApi' };
		const { state } = createHarness({
			workflowAvailable: true,
			eventItems: [announcement],
			derivedItems: [savedItem],
		});
		expect(state.rows.value[0].item).toEqual(savedItem);
	});

	it('recomputes row done-ness when completion state changes', () => {
		const { state, doneIds } = createHarness();

		expect(state.rows.value[0].isDone).toBe(false);

		doneIds.value = new Set([eventItem.id]);

		expect(state.rows.value[0].isDone).toBe(true);
	});

	it('produces no rows without an active artifact workflow', () => {
		const { state } = createHarness({ workflowId: undefined });

		expect(state.isAgentBuilding.value).toBe(false);
		expect(state.rows.value).toEqual([]);
		expect(vi.mocked(isAgentEditingWorkflow)).not.toHaveBeenCalled();
	});

	it('passes isAgentBuilding to the derivation as its paused signal', () => {
		const { editing } = createHarness({ agentEditing: true });

		const options = vi.mocked(useWorkflowSetupItems).mock.calls[0][1];
		expect(toValue(options?.paused)).toBe(true);

		editing.value = false;
		expect(toValue(options?.paused)).toBe(false);
	});

	it('refreshes announced snapshots during a build', () => {
		const { state, thread, refreshing, refreshWorkflow } = createHarness({ agentEditing: true });
		expect(refreshWorkflow).toHaveBeenCalledExactlyOnceWith({ force: true });
		refreshing.value = true;
		expect(state.isRefreshingWorkflow.value).toBe(true);
		refreshing.value = false;
		expect(state.isRefreshingWorkflow.value).toBe(false);
		thread.setupItemsByWorkflowId[WORKFLOW_ID] = [
			{ ...eventItem, nodeBindings: [{ nodeName: 'Slack' }] },
		];
		expect(refreshWorkflow).toHaveBeenCalledTimes(2);
	});

	it('reads no event items for a workflowId matching a prototype property', () => {
		const { state } = createHarness({ workflowId: 'constructor' });

		expect(state.rowSource.value).toBe('events');
		expect(state.rows.value).toEqual([]);
	});

	it('keeps settled event parameter rows visible in derived mode', () => {
		const settledParameters: InstanceAiSetupItem = {
			id: `${WORKFLOW_ID}:parameters:Old Sheets`,
			kind: 'parameters',
			nodeName: 'Old Sheets',
			parameterNames: ['documentId'],
		};
		const unresolvedParameters: InstanceAiSetupItem = {
			id: `${WORKFLOW_ID}:parameters:Ghost`,
			kind: 'parameters',
			nodeName: 'Ghost',
			parameterNames: ['url'],
		};
		const { state, doneIds } = createHarness({
			workflowAvailable: true,
			// The credential event row must not be re-added: credential rows
			// derive from workflow structure, so absence from the derivation
			// means the workflow no longer needs them.
			eventItems: [eventItem, settledParameters, unresolvedParameters],
			derivedItems: [derivedItem],
		});
		doneIds.value = new Set([settledParameters.id]);

		expect(state.rowSource.value).toBe('derived');
		expect(state.rows.value).toEqual([
			{ item: derivedItem, isDone: false },
			{ item: settledParameters, isDone: true },
		]);
	});
});
