import { defineComponent } from 'vue';
import { render } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { PolicyViolation } from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { createTestNode, createTestWorkflow, mockNodeTypeDescription } from '@/__tests__/mocks';
import { mockedStore } from '@/__tests__/utils';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { canvasEventBus } from '@/features/workflows/canvas/canvas.eventBus';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useUIStore } from '@/app/stores/ui.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { usePolicyViolationToast } from './usePolicyViolationToast';

const showMessageSpy = vi.hoisted(() => vi.fn());
const closeSpy = vi.fn();

showMessageSpy.mockReturnValue({ close: closeSpy });

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: showMessageSpy }),
}));

const trackSpy = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackSpy }),
}));

const versionPickerFlag = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/features/ndv/settings/composables/useNodeVersionPickerFlag', async () => {
	const { computed } = await import('vue');
	return { useNodeVersionPickerFlag: () => computed(() => versionPickerFlag.enabled) };
});

const SLACK_NODE_TYPE = 'n8n-nodes-base.slack';

const slackViolation: PolicyViolation = {
	kind: 'node-type-unavailable',
	checkId: 'node-type-availability',
	message: `Node type "${SLACK_NODE_TYPE}" is blocked by an instance policy`,
	subject: SLACK_NODE_TYPE,
	subjectType: 'nodeType',
	scope: 'instance',
};

function prepareWorkflowWithTwoSlackNodes() {
	const workflow = createTestWorkflow({
		id: 'w1',
		nodes: [
			createTestNode({ id: 'slack-1', name: 'Slack', type: SLACK_NODE_TYPE }),
			createTestNode({ id: 'set-1', name: 'Set', type: 'n8n-nodes-base.set' }),
			createTestNode({ id: 'slack-2', name: 'Slack1', type: SLACK_NODE_TYPE }),
		],
	});

	useWorkflowsStore().setWorkflowId(workflow.id);
	useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id)).hydrate(workflow);
}

function registerSlackNodeType() {
	mockedStore(useNodeTypesStore).getNodeType = vi
		.fn()
		.mockReturnValue(mockNodeTypeDescription({ name: SLACK_NODE_TYPE, displayName: 'Slack' }));
}

describe('usePolicyViolationToast', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		showMessageSpy.mockClear();
		closeSpy.mockClear();
		trackSpy.mockClear();
		useUIStore().currentView = VIEWS.WORKFLOW;
	});

	afterEach(() => {
		const { closePolicyViolationToast } = usePolicyViolationToast();
		for (const action of ['save', 'publish', 'execute'] as const) closePolicyViolationToast(action);
	});

	it('shows one toast that jumps to every node of the refused type', async () => {
		prepareWorkflowWithTwoSlackNodes();
		registerSlackNodeType();
		const emitSpy = vi.spyOn(canvasEventBus, 'emit');

		const { showPolicyViolationToast } = usePolicyViolationToast();

		showPolicyViolationToast(
			[slackViolation],
			'Problem saving',
			'save',
			createWorkflowDocumentId('w1'),
		);
		expect(showMessageSpy).toHaveBeenCalledTimes(1);

		const toastOptions = showMessageSpy.mock.calls[0][0];
		expect(toastOptions).toMatchObject({ title: 'Problem saving', type: 'error', duration: 0 });

		const { getByTestId } = render(defineComponent({ render: () => toastOptions.message }));
		expect(getByTestId('policy-violation')).toHaveTextContent('Slack node');

		await userEvent.click(getByTestId('policy-violation-jump'));

		expect(emitSpy).toHaveBeenCalledWith('nodes:select', {
			ids: ['slack-1', 'slack-2'],
			panIntoView: true,
		});
		expect(trackSpy).toHaveBeenCalledWith(
			TELEMETRY_EVENT.POLICIES.USER_JUMPED_TO_POLICY_VIOLATION,
			{
				refused_action: 'save',
				violation_kind: 'node-type-unavailable',
				violation_count: 1,
			},
		);

		emitSpy.mockRestore();
	});

	it('reports the violation count of the response, before the toast removes duplicates', async () => {
		prepareWorkflowWithTwoSlackNodes();
		registerSlackNodeType();

		const { showPolicyViolationToast } = usePolicyViolationToast();
		showPolicyViolationToast(
			[slackViolation, slackViolation],
			'Problem publishing',
			'publish',
			createWorkflowDocumentId('w1'),
		);

		const toastOptions = showMessageSpy.mock.calls[0][0];
		const { getAllByTestId } = render(defineComponent({ render: () => toastOptions.message }));
		expect(getAllByTestId('policy-violation')).toHaveLength(1);

		await userEvent.click(getAllByTestId('policy-violation-jump')[0]);

		expect(trackSpy).toHaveBeenCalledWith(
			TELEMETRY_EVENT.POLICIES.USER_JUMPED_TO_POLICY_VIOLATION,
			{
				refused_action: 'publish',
				violation_kind: 'node-type-unavailable',
				violation_count: 2,
			},
		);
	});

	it('names a blocked credential type and jumps to the nodes that use it', async () => {
		const workflow = createTestWorkflow({
			id: 'w-credentials',
			nodes: [
				createTestNode({
					id: 'github-1',
					name: 'GitHub',
					type: 'n8n-nodes-base.github',
					credentials: { githubApi: { id: 'c1', name: 'GitHub account' } },
				}),
				createTestNode({ id: 'set-1', name: 'Set', type: 'n8n-nodes-base.set' }),
			],
		});
		useWorkflowsStore().setWorkflowId(workflow.id);
		useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id)).hydrate(workflow);
		mockedStore(useCredentialsStore).getCredentialTypeByName = vi
			.fn()
			.mockReturnValue({ name: 'githubApi', displayName: 'GitHub API', properties: [] });
		const emitSpy = vi.spyOn(canvasEventBus, 'emit');

		const { showPolicyViolationToast } = usePolicyViolationToast();
		showPolicyViolationToast(
			[
				{
					kind: 'credential-type-unavailable',
					checkId: 'credential-type-availability',
					message: 'Credential type "githubApi" is blocked by an instance policy',
					subject: 'githubApi',
					subjectType: 'credentialType',
					scope: 'instance',
				},
			],
			'Problem saving',
			'save',
			createWorkflowDocumentId(workflow.id),
		);

		const { getByTestId } = render(
			defineComponent({ render: () => showMessageSpy.mock.calls[0][0].message }),
		);
		expect(getByTestId('policy-violation')).toHaveTextContent('GitHub API credential');

		await userEvent.click(getByTestId('policy-violation-jump'));

		expect(emitSpy).toHaveBeenCalledWith('nodes:select', { ids: ['github-1'], panIntoView: true });

		emitSpy.mockRestore();
	});

	it('closes the toast it showed before it shows the next one', () => {
		const { showPolicyViolationToast } = usePolicyViolationToast();

		showPolicyViolationToast(
			[slackViolation],
			'Problem saving',
			'save',
			createWorkflowDocumentId('w1'),
		);
		closeSpy.mockClear();
		showPolicyViolationToast(
			[slackViolation],
			'Problem saving',
			'save',
			createWorkflowDocumentId('w1'),
		);

		expect(closeSpy).toHaveBeenCalledTimes(1);
	});

	it('closes a save refusal once a save succeeds', () => {
		const { showPolicyViolationToast, closePolicyViolationToast } = usePolicyViolationToast();

		showPolicyViolationToast(
			[slackViolation],
			'Problem saving',
			'save',
			createWorkflowDocumentId('w1'),
		);
		closeSpy.mockClear();
		closePolicyViolationToast('save');

		expect(closeSpy).toHaveBeenCalledTimes(1);
	});

	it('keeps a publish refusal open after a save succeeds', () => {
		const { showPolicyViolationToast, closePolicyViolationToast } = usePolicyViolationToast();

		showPolicyViolationToast(
			[slackViolation],
			'Could not publish',
			'publish',
			createWorkflowDocumentId('w1'),
		);
		closeSpy.mockClear();
		closePolicyViolationToast('save');

		expect(closeSpy).not.toHaveBeenCalled();
	});

	it('offers no jump when the open workflow holds no node of the refused type', () => {
		useWorkflowsStore().setWorkflowId('w-empty');

		const { showPolicyViolationToast } = usePolicyViolationToast();

		showPolicyViolationToast(
			[slackViolation],
			'Problem saving',
			'save',
			createWorkflowDocumentId('w-empty'),
		);

		const { queryByTestId } = render(
			defineComponent({ render: () => showMessageSpy.mock.calls[0][0].message }),
		);
		expect(queryByTestId('policy-violation-jump')).not.toBeInTheDocument();
	});

	it.each([
		['another workflow is on the canvas', VIEWS.WORKFLOW, 'w2'],
		['the version history is open', VIEWS.WORKFLOW_HISTORY, 'w1'],
	])('offers no jump when %s', (_label, currentView, canvasWorkflowId) => {
		prepareWorkflowWithTwoSlackNodes();
		useUIStore().currentView = currentView;
		useWorkflowsStore().setWorkflowId(canvasWorkflowId);

		const { showPolicyViolationToast } = usePolicyViolationToast();
		showPolicyViolationToast(
			[slackViolation],
			'Problem publishing',
			'publish',
			createWorkflowDocumentId('w1'),
		);

		const { queryByTestId } = render(
			defineComponent({ render: () => showMessageSpy.mock.calls[0][0].message }),
		);
		expect(queryByTestId('policy-violation')).toBeInTheDocument();
		expect(queryByTestId('policy-violation-jump')).not.toBeInTheDocument();
	});

	describe('a deprecated version that can move', () => {
		const deprecatedVersionViolation: PolicyViolation = {
			kind: 'node-type-deprecated',
			checkId: 'deprecated-node-version',
			message: 'Version 1 of the Slack node is deprecated. Move "Slack" to a supported version.',
			subject: SLACK_NODE_TYPE,
			subjectType: 'nodeType',
		};

		function showOnSlackNodesOnTwoVersions(
			violation = deprecatedVersionViolation,
			{ markedDeprecated = true } = {},
		) {
			const workflow = createTestWorkflow({
				id: 'w1',
				nodes: [
					createTestNode({ id: 'slack-v1', name: 'Slack', type: SLACK_NODE_TYPE, typeVersion: 1 }),
					createTestNode({ id: 'slack-v2', name: 'Slack1', type: SLACK_NODE_TYPE, typeVersion: 2 }),
				],
			});
			useWorkflowsStore().setWorkflowId(workflow.id);
			useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id)).hydrate(workflow);
			useNodeTypesStore().setNodeTypes([
				mockNodeTypeDescription({
					name: SLACK_NODE_TYPE,
					displayName: 'Slack',
					version: 1,
					...(markedDeprecated && { deprecated: true as const }),
				}),
				mockNodeTypeDescription({ name: SLACK_NODE_TYPE, displayName: 'Slack', version: 2 }),
			]);

			usePolicyViolationToast().showPolicyViolationToast(
				[violation],
				'Problem saving',
				'save',
				createWorkflowDocumentId('w1'),
			);
			return render(defineComponent({ render: () => showMessageSpy.mock.calls[0][0].message }));
		}

		afterEach(() => {
			versionPickerFlag.enabled = false;
		});

		it('points to the Settings tab and jumps only to the nodes on the deprecated version', async () => {
			versionPickerFlag.enabled = true;
			const emitSpy = vi.spyOn(canvasEventBus, 'emit');

			const { getByTestId } = showOnSlackNodesOnTwoVersions();

			expect(getByTestId('policy-violation-scope')).toHaveTextContent(
				"Deprecated version. Move these nodes to a supported version in the node's Settings tab.",
			);

			await userEvent.click(getByTestId('policy-violation-jump'));

			expect(emitSpy).toHaveBeenCalledWith('nodes:select', {
				ids: ['slack-v1'],
				panIntoView: true,
			});

			emitSpy.mockRestore();
		});

		it('skips nodes on a supported version also under the node type wording', async () => {
			versionPickerFlag.enabled = true;
			const emitSpy = vi.spyOn(canvasEventBus, 'emit');

			const { getByTestId } = showOnSlackNodesOnTwoVersions({
				...deprecatedVersionViolation,
				checkId: 'deprecated-nodes',
			});
			await userEvent.click(getByTestId('policy-violation-jump'));

			expect(emitSpy).toHaveBeenCalledWith('nodes:select', {
				ids: ['slack-v1'],
				panIntoView: true,
			});

			emitSpy.mockRestore();
		});

		it('jumps to every node of the type when the loaded node types mark none as deprecated', async () => {
			versionPickerFlag.enabled = true;
			const emitSpy = vi.spyOn(canvasEventBus, 'emit');

			const { getByTestId } = showOnSlackNodesOnTwoVersions(deprecatedVersionViolation, {
				markedDeprecated: false,
			});
			await userEvent.click(getByTestId('policy-violation-jump'));

			expect(emitSpy).toHaveBeenCalledWith('nodes:select', {
				ids: ['slack-v1', 'slack-v2'],
				panIntoView: true,
			});

			emitSpy.mockRestore();
		});

		it('keeps the deprecated heading when the version picker is off', () => {
			const { getByTestId } = showOnSlackNodesOnTwoVersions();

			expect(getByTestId('policy-violation-scope')).toHaveTextContent(
				'Deprecated. Replace or remove these nodes.',
			);
		});
	});

	it('reports the backend messages to error telemetry instead of the rendered list', () => {
		useWorkflowsStore().setWorkflowId('w-on-canvas');
		const { showPolicyViolationToast } = usePolicyViolationToast();
		showPolicyViolationToast(
			[slackViolation],
			'Problem saving',
			'save',
			createWorkflowDocumentId('w1'),
		);

		expect(showMessageSpy).toHaveBeenCalledWith(expect.any(Object), false);
		expect(trackSpy).toHaveBeenCalledWith('Instance FE emitted error', {
			error_title: 'Problem saving',
			error_message: slackViolation.message,
			caused_by_credential: false,
			workflow_id: 'w1',
		});
	});
});
