import { describe, it, expect, vi, type MockInstance } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { computed, defineComponent, h, inject, nextTick, ref, shallowRef } from 'vue';
import { fireEvent, render, waitFor, within } from '@testing-library/vue';
import type { RouteLocationNormalizedLoaded } from 'vue-router';
import {
	createRunExecutionData,
	type IConnections,
	type INodeTypeDescription,
	type IRunData,
} from 'n8n-workflow';
import type { NodeTypeAvailabilityScope } from '@n8n/api-types';

import { createTestNode, createTestWorkflow } from '@/__tests__/mocks';
import { mockRestrictedNodeTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';

import NodeSettings from './NodeSettings.vue';
import { EditorEnabledFeaturesKey, NodeVersionNewParameterKey } from '@/app/constants';
import { MESSAGE_AN_AGENT_NODE_TYPE } from '@/app/constants/nodeTypes';
import { NdvAgentConfigKey } from '@/features/ndv/agents/composables/useNdvAgentConfig';
import type { UseNdvAgentConfigReturn } from '@/features/ndv/agents/composables/useNdvAgentConfig';
import { ndvEventBus } from '@/features/ndv/shared/ndv.eventBus';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import {
	createWorkflowDocumentId,
	injectWorkflowDocumentStore,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useHistoryStore } from '@/app/stores/history.store';
import { ChangeNodeVersionCommand, RenameNodeCommand, historyBus } from '@/app/models/history';
import { useCanvasOperations } from '@/app/composables/useCanvasOperations';
import { useHistoryHelper } from '@/app/composables/useHistoryHelper';
import type { RevertChangeNodeVersionPayload } from '@/app/models/history';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { getUsableCredentials } from '@/features/credentials/credentials.api';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

vi.mock('@/app/stores/workflowDocument.store', async () => {
	const actual = await vi.importActual('@/app/stores/workflowDocument.store');
	return { ...actual, injectWorkflowDocumentStore: vi.fn() };
});

vi.mock('@/features/credentials/credentials.api', async () => {
	const actual = await vi.importActual('@/features/credentials/credentials.api');
	return { ...actual, getUsableCredentials: vi.fn().mockResolvedValue([]) };
});

const versionPickerFlag = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/features/ndv/settings/composables/useNodeVersionPickerFlag', async () => {
	const { computed } = await import('vue');
	return { useNodeVersionPickerFlag: () => computed(() => versionPickerFlag.enabled) };
});

const saveCurrentWorkflow = vi.hoisted(() => vi.fn());
vi.mock('@/app/composables/useWorkflowSaving', () => ({
	useWorkflowSaving: () => ({ saveCurrentWorkflow }),
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({}),
	useRoute: () => ({ meta: {}, name: 'fake-route' }),
	RouterLink: { template: '<a><slot /></a>' },
}));

vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	const { useWorkflowsStore } = await import('@/app/stores/workflows.store');
	return {
		useWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
		useRouteWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
	};
});

const httpNode = createTestNode({
	name: 'HTTP Request',
	type: 'n8n-nodes-base.httpRequest',
	typeVersion: 4,
});

const httpNodeType = {
	displayName: 'HTTP Request',
	name: 'n8n-nodes-base.httpRequest',
	group: ['transform'],
	description: 'Make HTTP requests',
	version: 4,
	defaults: { name: 'HTTP Request' },
	inputs: ['main'],
	outputs: ['main'],
	properties: [{ displayName: 'URL', name: 'url', type: 'string', default: '' }],
} as unknown as INodeTypeDescription;

const agentNode = createTestNode({
	name: 'Message an Agent',
	type: MESSAGE_AN_AGENT_NODE_TYPE,
	typeVersion: 2,
});

const agentNodeType = {
	displayName: 'Message an Agent',
	name: MESSAGE_AN_AGENT_NODE_TYPE,
	group: ['transform'],
	description: 'Message an agent',
	version: 2,
	defaults: { name: 'Message an Agent' },
	inputs: ['main'],
	outputs: ['main'],
	properties: [
		// Mirrors the real v2 node: agentSource gates the agentId selector, and
		// the inline definition lives in a hidden parameter.
		{
			displayName: 'Agent Source',
			name: 'agentSource',
			type: 'hidden',
			default: 'referenced',
		},
		{
			displayName: 'Agent',
			name: 'agentId',
			type: 'agentSelector',
			default: { __rl: true, mode: 'list', value: '' },
			displayOptions: { show: { agentSource: ['referenced'] } },
		},
		{ displayName: 'Inline Agent', name: 'inlineAgent', type: 'hidden', default: {} },
		{ displayName: 'Message', name: 'text', type: 'string', default: '' },
		{
			displayName: 'Advanced',
			name: 'advanced',
			type: 'collection',
			placeholder: 'Add Option',
			default: {},
			options: [{ displayName: 'Session ID', name: 'sessionId', type: 'string', default: '' }],
		},
	],
} as unknown as INodeTypeDescription;

interface RenderOptions {
	runData?: IRunData;
	node?: typeof httpNode;
	/** The other nodes of the workflow. Each end of a connection must be a node. */
	nodes?: Array<typeof httpNode>;
	connections?: IConnections;
	nodeType?: INodeTypeDescription;
	/** Registers these descriptions and not `nodeType`. Use it for a node type with many versions. */
	nodeTypes?: INodeTypeDescription[];
	provide?: Record<symbol, unknown>;
	stubs?: Record<string, unknown>;
	canvasOnly?: boolean;
	props?: Record<string, unknown>;
	restrictedNodeTypes?: Record<string, NodeTypeAvailabilityScope>;
	/** Runs with the test pinia active, before the component mounts. */
	beforeMount?: () => void;
}

const renderNodeSettings = (options: RenderOptions = {}) => {
	const {
		runData,
		node = httpNode,
		nodes = [],
		connections = {},
		nodeType = httpNodeType,
		nodeTypes = [nodeType],
		provide = {},
		stubs = {},
		canvasOnly = false,
		props = {},
		restrictedNodeTypes = {},
		beforeMount,
	} = options;
	const pinia = createTestingPinia({ stubActions: false });
	setActivePinia(pinia);

	const workflow = createTestWorkflow({ nodes: [node, ...nodes], connections });
	const workflowsStore = useWorkflowsStore();
	const nodeTypesStore = useNodeTypesStore();
	const settingsStore = useSettingsStore();
	settingsStore.settings = { ...settingsStore.settings, canvasOnly };
	workflowsStore.setWorkflowId(workflow.id);
	const ndvStore = useNDVStore(createWorkflowDocumentId(workflow.id));
	const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id));

	workflowDocumentStore.hydrate(workflow);
	nodeTypesStore.setNodeTypes(nodeTypes);
	ndvStore.activeNodeName = node.name;
	mockRestrictedNodeTypes(restrictedNodeTypes);

	if (runData) {
		useWorkflowExecutionStateStore(createWorkflowDocumentId(workflow.id)).setWorkflowExecutionData({
			id: 'exec-1',
			workflowData: {
				...workflow,
				active: false,
				activeVersionId: null,
				isArchived: false,
				createdAt: '',
				updatedAt: '',
				versionId: '',
			},
			finished: true,
			mode: 'manual',
			status: 'success',
			startedAt: new Date(),
			createdAt: new Date(),
			data: createRunExecutionData({ resultData: { runData } }),
		} as never);
	}

	vi.mocked(injectWorkflowDocumentStore).mockReturnValue(
		shallowRef(useWorkflowDocumentStore(createWorkflowDocumentId(workflowsStore.workflowId))),
	);
	beforeMount?.();

	const renderResult = createComponentRenderer(NodeSettings, {
		global: {
			provide,
			stubs: {
				NodeExecuteButton: true,
				NodeCredentials: true,
				NodeWebhooks: true,
				NodeActionsList: true,
				NodeSettingsInvalidNodeWarning: true,
				ExperimentalEmbeddedNdvHeader: true,
				NDVSubConnections: true,
				ParameterInputList: true,
				FreeAiCreditsCallout: true,
				NodeStorageLimitCallout: true,
				QuickConnectBanner: true,
				CommunityNodeFooter: true,
				CommunityNodeUpdateInfo: true,
				AgentNdvReferencedSummary: true,
				AgentNdvInlineControls: true,
				...stubs,
			},
		},
	})({
		props: {
			dragging: false,
			pushRef: 'pushRef',
			readOnly: true,
			foreignCredentials: [],
			blockUI: false,
			executable: false,
			...props,
		},
	});

	return { ...renderResult, workflowDocumentStore };
};

/** Renders the test id the shared `NodeExecuteButton: true` stub drops, so its absence can be asserted. */
const nodeExecuteButtonStub = {
	NodeExecuteButton: { template: '<button data-test-id="node-execute-button" />' },
};

const urlUpdate = { node: httpNode.name, name: 'parameters.url', value: 'https://example.com' };
/** The store writes into the node object, so a test that writes must not share the fixture. */
const freshHttpNode = () => ({ ...httpNode, parameters: {} });

describe('NodeSettings', () => {
	it('shows the execute button for an executable node', async () => {
		const { findByTestId } = renderNodeSettings({
			props: { readOnly: false, executable: true },
			stubs: nodeExecuteButtonStub,
		});

		expect(await findByTestId('node-execute-button')).toBeInTheDocument();
	});

	it('applies a parameter update from the event bus', async () => {
		const { findByTestId, workflowDocumentStore } = renderNodeSettings({
			node: freshHttpNode(),
			props: { readOnly: false },
		});
		await findByTestId('tab-params');

		ndvEventBus.emit('updateParameterValue', urlUpdate);

		expect(workflowDocumentStore.getNodeByName(httpNode.name)?.parameters.url).toBe(
			'https://example.com',
		);
	});

	it('marks the workflow dirty after each nested custom span attribute edit', async () => {
		const { findByTestId, findAllByTestId, workflowDocumentStore } = renderNodeSettings({
			node: freshHttpNode(),
			props: { readOnly: false },
			stubs: {
				ParameterInputList: defineComponent({
					props: ['nodeValues'],
					emits: ['valueChanged'],
					setup(props, { emit }) {
						return () =>
							h('button', {
								'data-test-id': 'add-attribute',
								onClick: () => {
									const tags = (
										props.nodeValues as {
											customTelemetryTags: { tag: Array<{ key: string; value: string }> };
										}
									).customTelemetryTags.tag;
									tags.push({ key: '', value: '' });
									emit('valueChanged', { name: 'customTelemetryTags.tag', value: tags });
								},
							});
					},
				}),
			},
		});
		await findByTestId('tab-params');
		const markStateDirty = vi.mocked(useUIStore().markStateDirty);
		markStateDirty.mockClear();

		ndvEventBus.emit('updateParameterValue', {
			name: 'customTelemetryTags.tag',
			value: [{ key: '', value: '' }],
		});
		expect(markStateDirty).toHaveBeenCalledTimes(1);

		ndvEventBus.emit('updateParameterValue', {
			name: 'customTelemetryTags.tag[0].key',
			value: 'userIdentifier',
		});
		expect(markStateDirty).toHaveBeenCalledTimes(2);

		ndvEventBus.emit('updateParameterValue', {
			name: 'customTelemetryTags.tag[0].value',
			value: '={{ $json.foo }}',
		});
		expect(markStateDirty).toHaveBeenCalledTimes(3);

		const addButtons = await findAllByTestId('add-attribute');
		await fireEvent.click(addButtons[addButtons.length - 1]);
		expect(markStateDirty).toHaveBeenCalledTimes(4);

		ndvEventBus.emit('updateParameterValue', {
			name: 'customTelemetryTags.tag[1].key',
			value: 'region',
		});
		expect(markStateDirty).toHaveBeenCalledTimes(5);

		ndvEventBus.emit('updateParameterValue', {
			name: 'customTelemetryTags.tag[1].value',
			value: 'eu',
		});
		expect(markStateDirty).toHaveBeenCalledTimes(6);
		expect(workflowDocumentStore.getNodeByName(httpNode.name)?.customTelemetryTags).toEqual({
			tag: [
				{ key: 'userIdentifier', value: '={{ $json.foo }}' },
				{ key: 'region', value: 'eu' },
			],
		});
	});

	it('defaults to the Parameters tab when read-only and the active node has execution data', async () => {
		const runData: IRunData = {
			[httpNode.name]: [
				{
					startTime: 0,
					executionTime: 0,
					executionIndex: 0,
					source: [],
					data: {},
				},
			],
		};

		const { findByTestId } = renderNodeSettings({ runData });

		const paramsTab = await findByTestId('tab-params');
		await waitFor(() => {
			expect(paramsTab.querySelector('.tab')).toHaveAttribute('data-state', 'active');
		});
	});

	it('switches to the Settings tab when the user clicks it', async () => {
		const { findByTestId } = renderNodeSettings({});

		const paramsTab = await findByTestId('tab-params');
		const settingsTab = await findByTestId('tab-settings');

		await waitFor(() => {
			expect(paramsTab.querySelector('.tab')).toHaveAttribute('data-state', 'active');
		});

		const settingsTabClickable = settingsTab.querySelector<HTMLElement>('.tab');
		expect(settingsTabClickable).not.toBeNull();
		await fireEvent.mouseDown(settingsTabClickable!);

		await waitFor(() => {
			expect(settingsTab.querySelector('.tab')).toHaveAttribute('data-state', 'active');
			expect(paramsTab.querySelector('.tab')).toHaveAttribute('data-state', 'inactive');
		});
	});

	describe('feature request link', () => {
		it('renders the feature request link by default', async () => {
			const { findByTestId } = renderNodeSettings({});

			expect(await findByTestId('node-feature-request')).toBeInTheDocument();
		});

		it('hides the feature request link when in canvas-only mode', async () => {
			const { findByTestId, queryByTestId } = renderNodeSettings({ canvasOnly: true });

			await findByTestId('tab-params');
			expect(queryByTestId('node-feature-request')).not.toBeInTheDocument();
		});
	});

	describe('AI Agent node surfaces', () => {
		// The children are stubbed, so NodeSettings only checks the facade's
		// presence + mode. A missing `mode` resolves to referenced.
		const provide = {
			[NdvAgentConfigKey as symbol]: {} as UseNdvAgentConfigReturn,
		};

		it('renders the referenced summary on the Parameters tab', async () => {
			const { container } = renderNodeSettings({
				node: agentNode,
				nodeType: agentNodeType,
				provide,
			});

			await waitFor(() => {
				expect(container.querySelector('agent-ndv-referenced-summary-stub')).not.toBeNull();
			});
			expect(container.querySelector('agent-ndv-inline-controls-stub')).toBeNull();
		});

		it('renders the inline controls instead of the summary in inline mode', async () => {
			const { container } = renderNodeSettings({
				node: agentNode,
				nodeType: agentNodeType,
				provide: {
					[NdvAgentConfigKey as symbol]: { mode: ref('inline') } as UseNdvAgentConfigReturn,
				},
			});

			await waitFor(() => {
				expect(container.querySelector('agent-ndv-inline-controls-stub')).not.toBeNull();
			});
			expect(container.querySelector('agent-ndv-referenced-summary-stub')).toBeNull();
		});

		it('renders no agent surfaces when the facade is not provided', async () => {
			const { container, findByTestId } = renderNodeSettings({
				node: agentNode,
				nodeType: agentNodeType,
			});

			await findByTestId('tab-params');
			expect(container.querySelector('agent-ndv-referenced-summary-stub')).toBeNull();
		});

		describe('node credentials fetch', () => {
			// Render the slot so the NodeCredentials inside the parameter list mounts.
			const stubs = {
				ParameterInputList: { template: '<div><slot /></div>' },
				NodeCredentials: {
					props: ['skipCredentialsFetch'],
					template:
						'<div data-test-id="node-credentials-stub" :data-skip-fetch="String(skipCredentialsFetch)" />',
				},
			};

			it('skips the workflow-scoped fetch in inline mode', async () => {
				const { findByTestId } = renderNodeSettings({
					node: agentNode,
					nodeType: agentNodeType,
					provide: {
						[NdvAgentConfigKey as symbol]: { mode: ref('inline') } as UseNdvAgentConfigReturn,
					},
					stubs,
				});

				expect((await findByTestId('node-credentials-stub')).dataset.skipFetch).toBe('true');
			});

			it('keeps the fetch in referenced mode and for other nodes', async () => {
				const referenced = renderNodeSettings({
					node: agentNode,
					nodeType: agentNodeType,
					provide,
					stubs,
				});
				expect((await referenced.findByTestId('node-credentials-stub')).dataset.skipFetch).toBe(
					'false',
				);
				referenced.unmount();

				const other = renderNodeSettings({ provide, stubs });
				expect((await other.findByTestId('node-credentials-stub')).dataset.skipFetch).toBe('false');
			});

			it.each([
				{ mode: 'inline', keepsAgentScope: true },
				{ mode: 'referenced', keepsAgentScope: false },
			])(
				'$mode mode: the agent scope is kept after NodeCredentials mounts: $keepsAgentScope',
				async ({ mode, keepsAgentScope }) => {
					const agentScope = { projectId: 'project-1', forAgent: true };
					const { workflowDocumentStore } = renderNodeSettings({
						node: agentNode,
						nodeType: agentNodeType,
						provide: {
							[NdvAgentConfigKey as symbol]: { mode: ref(mode) } as UseNdvAgentConfigReturn,
						},
						stubs: {
							ParameterInputList: { template: '<div><slot /></div>' },
							NodeCredentials: false,
						},
						beforeMount: () => {
							// A saved workflow, so NodeCredentials has a workflow scope to fetch.
							const workflowId = useWorkflowsStore().workflowId;
							useWorkflowsListStore().workflowsById = {
								[workflowId]: { id: workflowId },
							} as unknown as ReturnType<typeof useWorkflowsListStore>['workflowsById'];
							// The inline agent controls fetch the agent scope before NodeCredentials mounts.
							void useCredentialsStore().fetchUsableCredentials(agentScope);
						},
					});

					await waitFor(() => {
						expect(useCredentialsStore().hasFetchedUsableCredentials).toBe(true);
					});
					expect(useCredentialsStore().hasUsableCredentialsForScope(agentScope)).toBe(
						keepsAgentScope,
					);
					expect(
						vi
							.mocked(getUsableCredentials)
							.mock.calls.some(
								([, scope]) =>
									'workflowId' in scope && scope.workflowId === workflowDocumentStore.workflowId,
							),
					).toBe(!keepsAgentScope);
				},
			);
		});

		it('renders no agent surfaces for a non-agent node', async () => {
			const { container, findByTestId } = renderNodeSettings({ provide });

			await findByTestId('tab-params');
			expect(container.querySelector('agent-ndv-referenced-summary-stub')).toBeNull();
		});
	});

	describe('restricted node type', () => {
		const pastRunProvide = (blockedNodeTypes: string[] = []) => ({
			[EditorEnabledFeaturesKey as symbol]: computed(() => ({
				pastRun: { blockedNodeTypes, blockedCredentialTypes: [] },
			})),
		});

		const restricted = {
			restrictedNodeTypes: { [httpNode.type]: 'instance' as const },
			props: { readOnly: false },
		};

		it('shows the parameters and the hint notice in a past run', async () => {
			const { findByTestId, queryByTestId } = renderNodeSettings({
				...restricted,
				props: { readOnly: true },
				provide: pastRunProvide(),
			});

			expect(await findByTestId('node-parameters')).toBeInTheDocument();
			expect(await findByTestId('node-restriction-hint-notice')).toBeInTheDocument();
			expect(queryByTestId('node-restricted-panel')).not.toBeInTheDocument();
		});

		it('keeps the restricted panel in a past run that was blocked for this node type', async () => {
			const { findByTestId, queryByTestId } = renderNodeSettings({
				...restricted,
				props: { readOnly: true },
				provide: pastRunProvide([httpNode.type]),
			});

			expect(await findByTestId('node-restricted-panel')).toBeInTheDocument();
			expect(queryByTestId('node-restriction-hint-notice')).not.toBeInTheDocument();
		});

		it('replaces the header and the parameters with the restricted panel', async () => {
			const { findByTestId, queryByTestId } = renderNodeSettings({
				...restricted,
				props: { readOnly: false, executable: true },
				stubs: nodeExecuteButtonStub,
			});

			expect(await findByTestId('node-restricted-panel')).toHaveTextContent(
				"An administrator blocked 'HTTP Request' on this instance.",
			);
			expect(queryByTestId('node-parameters')).not.toBeInTheDocument();
			expect(queryByTestId('tab-params')).not.toBeInTheDocument();
			expect(queryByTestId('node-execute-button')).not.toBeInTheDocument();
			expect(queryByTestId('node-restriction-hint-notice')).not.toBeInTheDocument();
		});

		it('ignores a parameter update from the event bus in a past run', async () => {
			const { findByTestId, workflowDocumentStore } = renderNodeSettings({
				...restricted,
				node: freshHttpNode(),
				props: { readOnly: true },
				provide: pastRunProvide(),
			});
			await findByTestId('node-restriction-hint-notice');

			ndvEventBus.emit('updateParameterValue', urlUpdate);

			expect(workflowDocumentStore.getNodeByName(httpNode.name)?.parameters.url).toBeUndefined();
		});

		it('ignores a parameter update from the event bus', async () => {
			const { findByTestId, workflowDocumentStore } = renderNodeSettings({
				...restricted,
				node: freshHttpNode(),
			});
			await findByTestId('node-restricted-panel');

			ndvEventBus.emit('updateParameterValue', urlUpdate);

			expect(workflowDocumentStore.getNodeByName(httpNode.name)?.parameters.url).toBeUndefined();
		});

		it('re-emits the replace action with the node id', async () => {
			const { findByTestId, emitted } = renderNodeSettings(restricted);

			await fireEvent.click(await findByTestId('node-restricted-replace'));

			expect(emitted('replaceNode')).toEqual([[httpNode.id]]);
		});

		it('offers no replace action while the canvas is read-only', async () => {
			const { findByTestId, queryByTestId } = renderNodeSettings({
				...restricted,
				props: { readOnly: true },
			});

			expect(await findByTestId('node-restricted-panel')).toBeInTheDocument();
			expect(queryByTestId('node-restricted-replace')).not.toBeInTheDocument();
		});

		it('locks the embedded header and offers no replace action', async () => {
			const { findByTestId, getByTestId, queryByTestId } = renderNodeSettings({
				...restricted,
				props: { readOnly: false, isEmbeddedInCanvas: true },
				stubs: {
					ExperimentalEmbeddedNdvHeader: {
						props: ['readOnly', 'hideTabs'],
						template:
							'<div data-test-id="embedded-ndv-header" :data-read-only="readOnly" :data-hide-tabs="hideTabs" />',
					},
				},
			});

			expect(await findByTestId('node-restricted-panel')).toBeInTheDocument();
			expect(queryByTestId('node-restricted-replace')).not.toBeInTheDocument();
			expect(getByTestId('embedded-ndv-header')).toHaveAttribute('data-read-only', 'true');
			expect(getByTestId('embedded-ndv-header')).toHaveAttribute('data-hide-tabs', 'true');
		});
	});

	it('ignores a parameter update from the event bus for a deprecated node', async () => {
		const { findByTestId, workflowDocumentStore } = renderNodeSettings({
			node: freshHttpNode(),
			nodeType: { ...httpNodeType, deprecated: true },
			props: { readOnly: false },
		});
		await findByTestId('tab-params');

		ndvEventBus.emit('updateParameterValue', urlUpdate);

		expect(workflowDocumentStore.getNodeByName(httpNode.name)?.parameters.url).toBeUndefined();
	});

	describe('sub-workflow restriction callout', () => {
		const calloutStub = {
			RestrictedSubWorkflowCallout: {
				props: ['parentWorkflowId', 'node', 'enabled', 'labelOf'],
				template:
					'<div data-test-id="sub-workflow-callout-stub" :data-parent="parentWorkflowId" :data-enabled="String(enabled)" :data-node="node.name" />',
			},
		};

		it('checks the active node for a builder who can update the workflow', async () => {
			const { findByTestId, workflowDocumentStore } = renderNodeSettings({
				stubs: calloutStub,
				props: { readOnly: false },
			});
			workflowDocumentStore.setScopes(['workflow:update']);

			const callout = await findByTestId('sub-workflow-callout-stub');
			await vi.waitFor(() => expect(callout).toHaveAttribute('data-enabled', 'true'));
			expect(callout).toHaveAttribute('data-parent', workflowDocumentStore.workflowId);
			expect(callout).toHaveAttribute('data-node', httpNode.name);
		});

		it('does not check in a read-only panel', async () => {
			const { findByTestId, workflowDocumentStore } = renderNodeSettings({ stubs: calloutStub });
			workflowDocumentStore.setScopes(['workflow:update']);

			expect(await findByTestId('sub-workflow-callout-stub')).toHaveAttribute(
				'data-enabled',
				'false',
			);
		});
	});

	describe('a node on a credential the user cannot use', () => {
		const exposeReadOnlyStubs = {
			ParameterInputList: {
				props: ['isReadOnly'],
				template: '<div data-test-id="parameters-stub" :data-read-only="isReadOnly"><slot /></div>',
			},
			NodeCredentials: {
				props: ['readonly'],
				template: '<div data-test-id="credentials-stub" :data-read-only="readonly" />',
			},
		};

		/** Every rendered instance: the params and settings tabs each hold a parameter list. */
		const readOnlyStates = async (
			findAllByTestId: (id: string) => Promise<HTMLElement[]>,
			testId: string,
		) => (await findAllByTestId(testId)).map((element) => element.getAttribute('data-read-only'));

		const renderOnForeignCredential = (readOnly = false) =>
			renderNodeSettings({
				props: { readOnly, foreignCredentials: ['alice-cred'] },
				stubs: exposeReadOnlyStubs,
			});

		it('keeps the parameters locked but the picker usable', async () => {
			const { findAllByTestId, getByText } = renderOnForeignCredential();

			expect(new Set(await readOnlyStates(findAllByTestId, 'parameters-stub'))).toEqual(
				new Set(['true']),
			);
			expect(await readOnlyStates(findAllByTestId, 'credentials-stub')).toEqual(['false']);
			expect(getByText(/Switch to a credential you can use/)).toBeInTheDocument();
		});

		it('locks the picker on a read-only canvas', async () => {
			const { findAllByTestId } = renderOnForeignCredential(true);

			expect(new Set(await readOnlyStates(findAllByTestId, 'parameters-stub'))).toEqual(
				new Set(['true']),
			);
			expect(await readOnlyStates(findAllByTestId, 'credentials-stub')).toEqual(['true']);
		});
	});

	describe('version picker', () => {
		const versionedType = (version: number, overrides: Partial<INodeTypeDescription> = {}) =>
			({ ...httpNodeType, version, defaultVersion: 2, ...overrides }) as INodeTypeDescription;

		const typeV1 = versionedType(1, {
			properties: [
				{ displayName: 'URL', name: 'url', type: 'string', default: '' },
				{ displayName: 'Timeout', name: 'timeout', type: 'number', default: 10 },
			],
		});
		const typeV2 = versionedType(2, {
			properties: [
				{ displayName: 'URL', name: 'url', type: 'string', default: '' },
				{ displayName: 'Timeout', name: 'timeout', type: 'number', default: 30 },
				{ displayName: 'Method', name: 'method', type: 'string', default: 'GET' },
				{ displayName: 'Token', name: 'token', type: 'string', default: '', required: true },
			],
		});
		const typeV2AndV2Point1 = versionedType(2, {
			version: [2, 2.1],
			defaultVersion: 2.1,
			properties: [
				{ displayName: 'URL', name: 'url', type: 'string', default: '' },
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'string',
					default: 'fast',
					displayOptions: { show: { '@version': [2.1] } },
				},
			],
		});

		/** The editor keeps the default values in the node, so the fixture has them too. */
		const nodeOnVersion = (typeVersion: number) => ({
			...httpNode,
			typeVersion,
			parameters: { url: 'https://example.com', timeout: 10 },
		});

		const pickerStubsEmitting = (version: number) => ({
			NodeVersionPicker: {
				props: ['nodeName', 'currentVersion', 'latest', 'versions', 'disabled'],
				emits: ['update'],
				template:
					'<button data-test-id="node-version-select" :data-node-name="nodeName" :data-current="currentVersion" :data-latest="latest" :data-versions="versions.join()" :data-disabled="String(disabled)" @click="$emit(\'update\', ' +
					version +
					')" />',
			},
			ParameterInputList: {
				props: ['parameters', 'nodeValues', 'hiddenIssuesInputs', 'path'],
				setup(props: { parameters: Array<{ name: string }>; path: string }) {
					const isNew = inject(NodeVersionNewParameterKey, () => false);
					const newNames = computed(() =>
						props.parameters
							.map(({ name }) => name)
							.filter((name) => isNew(props.path ? `${props.path}.${name}` : name))
							.join(),
					);
					return { newNames };
				},
				template:
					'<div data-test-id="parameters-stub" :data-path="path" :data-new="newNames" :data-names="parameters.map((parameter) => parameter.name).join()" :data-values="JSON.stringify(nodeValues.parameters)" :data-hidden-issues="hiddenIssuesInputs.join()" />',
			},
		});
		const pickerStubs = pickerStubsEmitting(2);

		const renderVersioned = (options: RenderOptions = {}) =>
			renderNodeSettings({
				node: nodeOnVersion(1),
				nodeTypes: [typeV1, typeV2],
				stubs: pickerStubs,
				...options,
				props: { readOnly: false, ...options.props },
			});

		beforeEach(() => {
			versionPickerFlag.enabled = true;
		});

		afterEach(() => {
			versionPickerFlag.enabled = false;
		});

		it('keeps the version line when the flag is off', async () => {
			versionPickerFlag.enabled = false;
			const { findByTestId, queryByTestId } = renderVersioned();

			expect(await findByTestId('node-version')).toHaveTextContent(
				'HTTP Request node version 1 (Latest version: 2)',
			);
			expect(queryByTestId('node-version-select')).not.toBeInTheDocument();
		});

		it.each([
			{ version: 2, deprecated: false, tag: '(Latest)' },
			{ version: 1, deprecated: true, tag: '(Deprecated)' },
		])('tags version $version as $tag', async ({ version, deprecated, tag }) => {
			versionPickerFlag.enabled = false;
			const { findByTestId } = renderVersioned({
				node: nodeOnVersion(version),
				nodeTypes: [{ ...typeV1, deprecated: deprecated || undefined }, typeV2],
			});

			expect(await findByTestId('node-version')).toHaveTextContent(
				`HTTP Request node version ${version} ${tag}`,
			);
		});

		it('hides the issues of a new node and shows the issues of a loaded node', async () => {
			for (const { pristine, hiddenIssues } of [
				{ pristine: true, hiddenIssues: 'credentials,url,timeout' },
				{ pristine: false, hiddenIssues: '' },
			]) {
				const { findAllByTestId, unmount } = renderVersioned({
					beforeMount: () =>
						useWorkflowDocumentStore(
							createWorkflowDocumentId(useWorkflowsStore().workflowId),
						).setNodePristine(httpNode.name, pristine),
				});

				const [parameters] = await findAllByTestId('parameters-stub');
				expect(parameters).toHaveAttribute('data-hidden-issues', hiddenIssues);
				unmount();
			}
		});

		it('shows the picker with the listed versions when the flag is on', async () => {
			const { findByTestId, queryByTestId } = renderVersioned();

			const picker = await findByTestId('node-version-select');
			expect(picker).toHaveAttribute('data-node-name', 'HTTP Request');
			expect(picker).toHaveAttribute('data-current', '1');
			expect(picker).toHaveAttribute('data-latest', '2');
			expect(picker).toHaveAttribute('data-versions', '2,1');
			expect(picker).toHaveAttribute('data-disabled', 'false');
			expect(queryByTestId('node-version')).not.toBeInTheDocument();
		});

		it('keeps the version line for a node type with one version', async () => {
			const { findByTestId, queryByTestId } = renderVersioned({ nodeTypes: [typeV1] });

			expect(await findByTestId('node-version')).toBeInTheDocument();
			expect(queryByTestId('node-version-select')).not.toBeInTheDocument();
		});

		it('keeps the version line when embedded in the canvas', async () => {
			const { findByTestId, queryByTestId } = renderVersioned({
				props: { isEmbeddedInCanvas: true },
			});

			expect(await findByTestId('node-version')).toBeInTheDocument();
			expect(queryByTestId('node-version-select')).not.toBeInTheDocument();
		});

		it('disables the picker on a read-only canvas', async () => {
			const { findByTestId } = renderVersioned({ props: { readOnly: true } });

			expect(await findByTestId('node-version-select')).toHaveAttribute('data-disabled', 'true');
		});

		it('keeps the node as it is when the picker emits on a read-only canvas', async () => {
			const { findByTestId, workflowDocumentStore } = renderVersioned({
				props: { readOnly: true },
			});
			const picker = await findByTestId('node-version-select');
			const markStateDirty = vi.mocked(useUIStore().markStateDirty);
			markStateDirty.mockClear();

			await fireEvent.click(picker);

			expect(workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion).toBe(1);
			expect(markStateDirty).not.toHaveBeenCalled();
			expect(useNDVStore(workflowDocumentStore.documentId).nodeVersionChanges).toEqual({});
			expect(useHistoryStore().undoStack).toEqual([]);
		});

		it('saves pending edits before the version change and the change after it', async () => {
			saveCurrentWorkflow.mockReset().mockResolvedValue(true);
			const { findByTestId, workflowDocumentStore } = renderVersioned();
			const calls: string[] = [];
			saveCurrentWorkflow.mockImplementation(async () => {
				calls.push(`save at v${workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion}`);
				return await Promise.resolve(true);
			});
			Object.assign(useUIStore(), { stateIsDirty: true });

			await fireEvent.click(await findByTestId('node-version-select'));

			await waitFor(() => expect(calls).toEqual(['save at v1', 'save at v2']));
		});

		it('moves a deprecated node with pending edits in one save, as the server refuses the save before it', async () => {
			const { findByTestId, workflowDocumentStore } = renderVersioned({
				nodeTypes: [{ ...typeV1, deprecated: true }, typeV2],
			});
			const calls: string[] = [];
			saveCurrentWorkflow.mockReset().mockImplementation(async () => {
				const version = workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion;
				calls.push(`save at v${version}`);
				return await Promise.resolve(version !== 1);
			});
			Object.assign(useUIStore(), { stateIsDirty: true });

			await fireEvent.click(await findByTestId('node-version-select'));

			await waitFor(() => expect(calls).toEqual(['save at v2']));
			expect(workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion).toBe(2);
		});

		it('disables the picker while the save runs', async () => {
			let finishSave: (saved: boolean) => void = () => {};
			saveCurrentWorkflow
				.mockReset()
				.mockReturnValue(new Promise<boolean>((resolve) => (finishSave = resolve)));
			const { findByTestId } = renderVersioned();
			Object.assign(useUIStore(), { stateIsDirty: true });
			const picker = await findByTestId('node-version-select');

			await fireEvent.click(picker);
			await waitFor(() => expect(picker).toHaveAttribute('data-disabled', 'true'));

			finishSave(false);
			await waitFor(() => expect(picker).toHaveAttribute('data-disabled', 'false'));
		});

		it('keeps the node as it is when the save before the change fails', async () => {
			const track = vi.spyOn(useTelemetry(), 'track');
			saveCurrentWorkflow.mockReset().mockResolvedValue(false);
			const { findByTestId, workflowDocumentStore } = renderVersioned();
			Object.assign(useUIStore(), { stateIsDirty: true });

			await fireEvent.click(await findByTestId('node-version-select'));

			await waitFor(() => expect(saveCurrentWorkflow).toHaveBeenCalledTimes(1));
			expect(workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion).toBe(1);
			expect(track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_CHANGED_NODE_VERSION,
				expect.anything(),
			);
		});

		it('writes a version that shares its description with other versions', async () => {
			const { findByTestId, workflowDocumentStore, getByTestId } = renderVersioned({
				nodeTypes: [typeV1, typeV2AndV2Point1],
				stubs: pickerStubsEmitting(2.1),
			});

			await fireEvent.click(await findByTestId('node-version-select'));

			const node = workflowDocumentStore.getNodeByName(httpNode.name);
			expect(node?.typeVersion).toBe(2.1);
			expect(node?.parameters.mode).toBe('fast');

			const banner = getByTestId('node-version-change-banner');
			expect(banner).toHaveTextContent('Updated to version 2.1');
			expect(banner).toHaveTextContent('All parameters are set.');
			expect(banner.querySelector('details')).toBeNull();
		});

		it.each([
			['the panel has no active node', null],
			['another node is the active node', 'Other node'],
		])('keeps the version line when %s', async (_, activeNodeName) => {
			const node = nodeOnVersion(1);
			const { findByTestId, queryByTestId } = renderVersioned({
				node,
				props: { activeNode: node },
				beforeMount: () => {
					useNDVStore(createWorkflowDocumentId(useWorkflowsStore().workflowId)).activeNodeName =
						activeNodeName;
				},
			});

			expect(await findByTestId('node-version')).toBeInTheDocument();
			expect(queryByTestId('node-version-select')).not.toBeInTheDocument();
		});

		it.each([true, false])(
			'shows the banner of a stored version change only with the flag on: %s',
			async (enabled) => {
				versionPickerFlag.enabled = enabled;
				const node = nodeOnVersion(1);
				const { findByTestId, queryByTestId } = renderVersioned({
					node,
					beforeMount: () => {
						useNDVStore(
							createWorkflowDocumentId(useWorkflowsStore().workflowId),
						).setNodeVersionChange(node.id, {
							setAside: [],
							changedDefaults: [],
							removedConnections: [],
							droppedCredentials: [],
							fromVersion: 1,
							toVersion: 1,
						});
					},
				});
				await findByTestId('tab-params');

				if (enabled) {
					expect(queryByTestId('node-version-change-banner')).toBeInTheDocument();
				} else {
					expect(queryByTestId('node-version-change-banner')).not.toBeInTheDocument();
				}
			},
		);

		describe('new parameter tags', () => {
			/**
			 * Waits for the three parameter lists: the node parameters, the parameters of the
			 * Settings tab and the node settings. The last one has no path prefix.
			 */
			const expectNewNames = async (
				findAllByTestId: (id: string) => Promise<HTMLElement[]>,
				expected: string,
			) =>
				await waitFor(async () =>
					expect(
						(await findAllByTestId('parameters-stub')).map((list) => [
							list.getAttribute('data-path'),
							list.getAttribute('data-new'),
						]),
					).toEqual([
						['parameters', expected],
						['parameters', ''],
						['', ''],
					]),
				);

			it('marks the parameters that the old description does not have', async () => {
				// `notes` is also the name of a node setting. That list has no path prefix.
				const typeV2WithNotes = versionedType(2, {
					properties: [
						...typeV2.properties,
						{ displayName: 'Notes', name: 'notes', type: 'string', default: '' },
					],
				});
				const { findByTestId, findAllByTestId } = renderVersioned({
					nodeTypes: [typeV1, typeV2WithNotes],
				});
				await expectNewNames(findAllByTestId, '');

				await fireEvent.click(await findByTestId('node-version-select'));

				await expectNewNames(findAllByTestId, 'method,token,notes');
			});

			it('marks the parameter that a shared description shows from the new version', async () => {
				const { findByTestId, findAllByTestId } = renderVersioned({
					node: nodeOnVersion(2),
					nodeTypes: [typeV1, typeV2AndV2Point1],
					stubs: pickerStubsEmitting(2.1),
				});

				await fireEvent.click(await findByTestId('node-version-select'));

				await expectNewNames(findAllByTestId, 'mode');
			});

			it.each([
				[true, 'method,token'],
				[false, ''],
			])(
				'marks the parameters of a stored version change only with the flag on: %s',
				async (enabled, expected) => {
					versionPickerFlag.enabled = enabled;
					const node = nodeOnVersion(2);
					const { findAllByTestId } = renderVersioned({
						node,
						beforeMount: () => {
							useNDVStore(
								createWorkflowDocumentId(useWorkflowsStore().workflowId),
							).setNodeVersionChange(node.id, {
								setAside: [],
								changedDefaults: [],
								removedConnections: [],
								droppedCredentials: [],
								fromVersion: 1,
								toVersion: 2,
							});
						},
					});

					await expectNewNames(findAllByTestId, expected);
				},
			);
		});

		it('writes the default for a value that the new version does not accept', async () => {
			const formatProperty = (options: string[]) => ({
				displayName: 'Format',
				name: 'format',
				type: 'options' as const,
				default: 'json',
				options: options.map((value) => ({ name: value, value })),
			});
			const { findByTestId, workflowDocumentStore } = renderVersioned({
				node: { ...httpNode, typeVersion: 1, parameters: { format: 'xml' } },
				nodeTypes: [
					versionedType(1, { properties: [formatProperty(['json', 'xml'])] }),
					versionedType(2, { properties: [formatProperty(['json', 'text'])] }),
				],
			});

			await fireEvent.click(await findByTestId('node-version-select'));

			const node = workflowDocumentStore.getNodeByName(httpNode.name);
			expect(node?.typeVersion).toBe(2);
			expect(node?.parameters).toEqual({ format: 'json' });
		});

		describe('after the user confirms a version', () => {
			const renderAndUpdate = async (options: RenderOptions = {}) => {
				const rendered = renderVersioned(options);
				const settingsTab = await rendered.findByTestId('tab-settings');
				await fireEvent.mouseDown(settingsTab.querySelector<HTMLElement>('.tab')!);
				await waitFor(() => {
					expect(settingsTab.querySelector('.tab')).toHaveAttribute('data-state', 'active');
				});
				const [parametersBefore] = await rendered.findAllByTestId('parameters-stub');
				const hiddenIssuesBefore = parametersBefore.getAttribute('data-hidden-issues');
				const markStateDirty = vi.mocked(useUIStore().markStateDirty);
				markStateDirty.mockClear();

				await fireEvent.click(await rendered.findByTestId('node-version-select'));

				return { ...rendered, hiddenIssuesBefore, markStateDirty };
			};

			it('writes the version and the parameters of that version to the node', async () => {
				const { workflowDocumentStore, markStateDirty } = await renderAndUpdate();

				const node = workflowDocumentStore.getNodeByName(httpNode.name);
				expect(node?.typeVersion).toBe(2);
				// `timeout` was at the old default, so it takes the new default.
				// `method` and `token` are new and are written with their defaults.
				expect(node?.parameters).toEqual({
					url: 'https://example.com',
					timeout: 30,
					method: 'GET',
					token: '',
				});
				expect(markStateDirty).toHaveBeenCalledTimes(1);
			});

			it('reports the required parameter of that version that has no value', async () => {
				const { workflowDocumentStore } = await renderAndUpdate();

				const node = workflowDocumentStore.getNodeByName(httpNode.name);
				expect(node?.issues?.parameters?.token).toEqual(['Parameter "Token" is required.']);
			});

			it('shows the Parameters tab with the parameters of that version', async () => {
				const { findByTestId, findAllByTestId, hiddenIssuesBefore } = await renderAndUpdate();

				const paramsTab = await findByTestId('tab-params');
				await waitFor(() => {
					expect(paramsTab.querySelector('.tab')).toHaveAttribute('data-state', 'active');
				});

				const [parameters] = await findAllByTestId('parameters-stub');
				expect(parameters).toHaveAttribute('data-names', 'url,timeout,method,token');
				expect(JSON.parse(parameters.getAttribute('data-values') ?? '')).toEqual({
					url: 'https://example.com',
					timeout: 30,
					method: 'GET',
					token: '',
				});
				expect(hiddenIssuesBefore).toBe('credentials,url,timeout');
				expect(parameters).toHaveAttribute('data-hidden-issues', '');
			});

			it('keeps the version change with the version the node came from', async () => {
				const { workflowDocumentStore } = await renderAndUpdate();

				const node = workflowDocumentStore.getNodeByName(httpNode.name);
				expect(node?.typeVersion).toBe(2);
				expect(useNDVStore(workflowDocumentStore.documentId).nodeVersionChanges).toEqual({
					[httpNode.id]: {
						setAside: [],
						changedDefaults: [
							{ name: 'timeout', displayName: 'Timeout', oldDefault: 10, newDefault: 30 },
						],
						removedConnections: [],
						droppedCredentials: [],
						fromVersion: 1,
						toVersion: 2,
					},
				});
			});

			it('shows the banner only while the node is on the version of the change', async () => {
				const { workflowDocumentStore, queryByTestId } = await renderAndUpdate();
				const node = workflowDocumentStore.getNodeByName(httpNode.name)!;
				const updatedParameters = { ...node.parameters };
				expect(queryByTestId('node-version-change-banner')).toBeInTheDocument();

				workflowDocumentStore.setNodeTypeVersion(httpNode.name, 1, httpNode.parameters);
				await nextTick();
				expect(queryByTestId('node-version-change-banner')).not.toBeInTheDocument();

				workflowDocumentStore.setNodeTypeVersion(httpNode.name, 2, updatedParameters);
				await nextTick();
				expect(queryByTestId('node-version-change-banner')).toBeInTheDocument();
			});

			it('turns the banner green when the required parameter of that version gets a value', async () => {
				const { getByTestId, findByText } = await renderAndUpdate();

				const banner = getByTestId('node-version-change-banner');
				expect(banner).toHaveTextContent('Updated to version 2');
				expect(banner).toHaveTextContent('Set the highlighted parameters below.');
				const [defaultsRow] = within(getByTestId('node-version-change-defaults')).getAllByRole(
					'listitem',
				);
				expect(Array.from(defaultsRow.children, (part) => part.textContent)).toEqual([
					'Timeout',
					'10',
					'→',
					'30',
				]);

				ndvEventBus.emit('updateParameterValue', {
					node: httpNode.name,
					name: 'parameters.token',
					value: 'x',
				});

				expect(await findByText(/All parameters are set\./)).toBeInTheDocument();
			});

			const otherNode = (name: string) =>
				createTestNode({ name, type: httpNode.type, typeVersion: 2 });
			const main = (node: string, index = 0) => ({ node, type: 'main' as const, index });
			const twoOutputs = () => ({ main: [[main('A')], [main('B')]] });

			it('removes the connection of an output that the version does not have', async () => {
				const { workflowDocumentStore, getByTestId } = await renderAndUpdate({
					nodeTypes: [{ ...typeV1, outputs: ['main', 'main'] }, typeV2],
					nodes: [otherNode('A'), otherNode('B')],
					connections: { [httpNode.name]: twoOutputs() },
				});

				// The store removes the connection and keeps the slot.
				expect(workflowDocumentStore.connectionsBySourceNode[httpNode.name]).toEqual({
					main: [[main('A')], []],
				});
				expect(
					getByTestId('node-version-change-connections').querySelector('summary'),
				).toHaveTextContent('1 connection removed');
			});

			// The store writes into the connections it is given, so each test gets its own.
			const bothOutputs = () => ({ main: [[main('A')], [main('B')]] });
			const withRemovedConnection = (): RenderOptions => ({
				nodeTypes: [{ ...typeV1, outputs: ['main', 'main'] }, typeV2],
				nodes: [otherNode('A'), otherNode('B')],
				connections: { [httpNode.name]: bothOutputs() },
			});

			const revertHandlers: Array<(payload: RevertChangeNodeVersionPayload) => void> = [];
			const onRevert = (handler: (payload: RevertChangeNodeVersionPayload) => void) => {
				revertHandlers.push(handler);
				historyBus.on('revertChangeNodeVersion', handler);
			};
			const lastCommand = () => {
				const command = useHistoryStore().undoStack.at(-1);
				if (!(command instanceof ChangeNodeVersionCommand)) throw new Error('No version command');
				return command;
			};
			const callsOf = (track: MockInstance, event: unknown) =>
				track.mock.calls.filter(([tracked]) => tracked === event);

			afterEach(() => {
				revertHandlers
					.splice(0)
					.forEach((handler) => historyBus.off('revertChangeNodeVersion', handler));
			});

			it('adds one history entry that holds the node and the connections from before', async () => {
				const { workflowDocumentStore } = await renderAndUpdate(withRemovedConnection());
				const idOf = (name: string) => workflowDocumentStore.getNodeByName(name)!.id;
				const wire = (target: string, index: number) => [
					{ nodeId: httpNode.id, type: 'main', index },
					{ nodeId: idOf(target), type: 'main', index: 0 },
				];

				expect(useHistoryStore().undoStack).toHaveLength(1);
				const payloads: RevertChangeNodeVersionPayload[] = [];
				onRevert((payload) => payloads.push(payload));
				await lastCommand().revert();

				expect(payloads).toHaveLength(1);
				expect(payloads[0]).toMatchObject({
					nodeId: httpNode.id,
					fromVersion: 2,
					// Every wire of the node from before, by node id.
					connections: [wire('A', 0), wire('B', 1)],
				});
				// The store wrote into the node object after the copy was taken.
				expect(payloads[0].restoreTo).toEqual({
					name: httpNode.name,
					typeVersion: 1,
					parameters: { url: 'https://example.com', timeout: 10 },
				});
			});

			it('tracks the version change with what did not carry over', async () => {
				const track = vi.spyOn(useTelemetry(), 'track');
				const { workflowDocumentStore } = await renderAndUpdate(withRemovedConnection());

				expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.WORKFLOW.USER_CHANGED_NODE_VERSION, {
					workflow_id: workflowDocumentStore.workflowId,
					push_ref: 'pushRef',
					node_id: httpNode.id,
					node_type: httpNode.type,
					from_version: 1,
					to_version: 2,
					set_aside_count: 0,
					changed_default_count: 1,
					removed_connection_count: 1,
					credential_dropped: false,
				});
				expect(callsOf(track, TELEMETRY_EVENT.WORKFLOW.USER_CHANGED_NODE_VERSION)).toHaveLength(1);
			});

			it('tracks only the set-aside values that are not blank', async () => {
				const track = vi.spyOn(useTelemetry(), 'track');
				const formatProperty = (options: string[]) => ({
					displayName: 'Format',
					name: 'format',
					type: 'options' as const,
					default: 'json',
					options: options.map((value) => ({ name: value, value })),
				});
				const { workflowDocumentStore } = await renderAndUpdate({
					node: { ...httpNode, typeVersion: 1, parameters: { format: 'xml', note: '' } },
					nodeTypes: [
						versionedType(1, {
							properties: [
								formatProperty(['json', 'xml']),
								{ displayName: 'Note', name: 'note', type: 'string', default: 'none' },
							],
						}),
						versionedType(2, { properties: [formatProperty(['json', 'text'])] }),
					],
				});

				expect(
					useNDVStore(workflowDocumentStore.documentId).nodeVersionChanges[httpNode.id].setAside,
				).toHaveLength(2);
				expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.WORKFLOW.USER_CHANGED_NODE_VERSION, {
					workflow_id: workflowDocumentStore.workflowId,
					push_ref: 'pushRef',
					node_id: httpNode.id,
					node_type: httpNode.type,
					from_version: 1,
					to_version: 2,
					set_aside_count: 1,
					changed_default_count: 0,
					removed_connection_count: 0,
					credential_dropped: false,
				});
			});

			it('does not track the banner Undo when the revert is skipped', async () => {
				const track = vi.spyOn(useTelemetry(), 'track');
				// No listener reverts the command, so the history store puts it back.
				const { getByTestId } = await renderAndUpdate();
				const command = lastCommand();

				await fireEvent.click(getByTestId('node-version-change-undo'));

				await waitFor(() => expect(useHistoryStore().undoStack).toEqual([command]));
				// The store puts the command back before the click handler continues.
				await new Promise((resolve) => setTimeout(resolve, 0));
				expect(
					callsOf(track, TELEMETRY_EVENT.WORKFLOW.USER_UNDID_NODE_VERSION_CHANGE),
				).toHaveLength(0);
				expect(callsOf(track, 'User hit undo')).toHaveLength(0);
				expect(useHistoryStore().redoStack).toHaveLength(0);
			});

			describe('Undo in the banner', () => {
				const v1Parameters = { url: 'https://example.com', timeout: 10 };
				const v2Parameters = { ...v1Parameters, timeout: 30, method: 'GET', token: '' };

				beforeEach(() => {
					onRevert((payload) => useCanvasOperations().revertChangeNodeVersion(payload));
				});

				/** Emits `undo` whatever its props are, and records the version of each render. */
				const bannerStub = (renderedVersions: number[] = []) =>
					defineComponent({
						props: ['node'],
						emits: ['undo'],
						setup(props, { emit }) {
							return () => {
								renderedVersions.push(props.node.typeVersion);
								return h('button', {
									'data-test-id': 'node-version-change-undo',
									onClick: () => emit('undo'),
								});
							};
						},
					});

				it('puts the node and its connections back and takes the history entry', async () => {
					const rendered = await renderAndUpdate(withRemovedConnection());
					const { workflowDocumentStore, getByTestId, queryByTestId } = rendered;
					const edited = { ...v2Parameters, url: 'https://edited.example' };
					const credentials = { httpBasicAuth: { id: '2', name: 'Other' } };
					workflowDocumentStore.setNodeParameters({ name: httpNode.name, value: edited });
					workflowDocumentStore.updateNodeProperties({
						name: httpNode.name,
						properties: { credentials: structuredClone(credentials) },
					});

					await fireEvent.click(getByTestId('node-version-change-undo'));

					const node = () => workflowDocumentStore.getNodeByName(httpNode.name);
					expect(node()?.typeVersion).toBe(1);
					expect(node()?.parameters).toEqual(v1Parameters);
					expect(workflowDocumentStore.connectionsBySourceNode[httpNode.name]).toEqual(
						bothOutputs(),
					);
					expect(useHistoryStore().undoStack).toEqual([]);
					expect(useHistoryStore().redoStack).toHaveLength(1);
					expect(queryByTestId('node-version-change-banner')).not.toBeInTheDocument();

					// Redo brings back the update with the edits made after it.
					await (useHistoryStore().popUndoableToRedo() as ChangeNodeVersionCommand).revert();

					expect(node()?.typeVersion).toBe(2);
					expect(node()?.parameters).toEqual(edited);
					expect(node()?.credentials).toEqual(credentials);
					expect(workflowDocumentStore.connectionsBySourceNode[httpNode.name]).toEqual({
						main: [[main('A')], []],
					});
					// The banner returns with the version it describes.
					expect(queryByTestId('node-version-change-banner')).toBeInTheDocument();
				});

				it('hides Undo while the save after the update runs', async () => {
					let finishSave: (saved: boolean) => void = () => {};
					saveCurrentWorkflow.mockImplementation(
						async () => await new Promise<boolean>((resolve) => (finishSave = resolve)),
					);
					try {
						const { findByTestId, queryByTestId } = await renderAndUpdate();
						await findByTestId('node-version-change-banner');

						expect(queryByTestId('node-version-change-undo')).not.toBeInTheDocument();
						finishSave(true);
						expect(await findByTestId('node-version-change-undo')).toBeInTheDocument();
					} finally {
						saveCurrentWorkflow.mockReset();
					}
				});

				it('marks the workflow as changed', async () => {
					const { getByTestId, markStateDirty } = await renderAndUpdate();
					markStateDirty.mockClear();

					await fireEvent.click(getByTestId('node-version-change-undo'));

					expect(markStateDirty).toHaveBeenCalled();
				});

				it('tracks the Undo with the versions of the change it reverts', async () => {
					const track = vi.spyOn(useTelemetry(), 'track');
					const { workflowDocumentStore, getByTestId } = await renderAndUpdate();

					await fireEvent.click(getByTestId('node-version-change-undo'));

					await waitFor(() =>
						expect(track).toHaveBeenCalledWith(
							TELEMETRY_EVENT.WORKFLOW.USER_UNDID_NODE_VERSION_CHANGE,
							{
								workflow_id: workflowDocumentStore.workflowId,
								push_ref: 'pushRef',
								node_id: httpNode.id,
								node_type: httpNode.type,
								from_version: 1,
								to_version: 2,
							},
						),
					);
				});

				it('tracks each Undo and no second version change after a redo', async () => {
					const track = vi.spyOn(useTelemetry(), 'track');
					const { getByTestId, findByTestId } = await renderAndUpdate();
					const undos = () =>
						callsOf(track, TELEMETRY_EVENT.WORKFLOW.USER_UNDID_NODE_VERSION_CHANGE);

					await fireEvent.click(getByTestId('node-version-change-undo'));
					await waitFor(() => expect(undos()).toHaveLength(1));
					const history = useHistoryStore();
					await history.revertCommand(
						history.popUndoableToRedo() as ChangeNodeVersionCommand,
						'redo',
					);
					await nextTick();
					await fireEvent.click(await findByTestId('node-version-change-undo'));

					await waitFor(() => expect(undos()).toHaveLength(2));
					expect(undos()[1]).toEqual(undos()[0]);
					expect(callsOf(track, TELEMETRY_EVENT.WORKFLOW.USER_CHANGED_NODE_VERSION)).toHaveLength(
						1,
					);
				});

				it('keeps a node that is not on the version the command expects to leave', async () => {
					const { workflowDocumentStore } = await renderAndUpdate();
					const edited = { ...v1Parameters, url: 'https://edited.example' };
					// The node is on another version than the command expects to leave (2).
					workflowDocumentStore.setNodeTypeVersion(httpNode.name, 1, edited);

					await lastCommand().revert();

					const node = workflowDocumentStore.getNodeByName(httpNode.name);
					expect(node?.typeVersion).toBe(1);
					expect(node?.parameters).toEqual(edited);
				});

				it('restores the credential that the user changed after the update', async () => {
					const credentials = { httpBasicAuth: { id: '1', name: 'My Basic Auth' } };
					const { workflowDocumentStore, getByTestId } = await renderAndUpdate({
						node: { ...nodeOnVersion(1), credentials: structuredClone(credentials) },
					});
					workflowDocumentStore.updateNodeProperties({
						name: httpNode.name,
						properties: { credentials: { httpBasicAuth: { id: '2', name: 'Other' } } },
					});

					await fireEvent.click(getByTestId('node-version-change-undo'));

					expect(workflowDocumentStore.getNodeByName(httpNode.name)?.credentials).toEqual(
						credentials,
					);
				});

				it('removes the credential that the user added after the update', async () => {
					const { workflowDocumentStore, getByTestId } = await renderAndUpdate();
					workflowDocumentStore.updateNodeProperties({
						name: httpNode.name,
						properties: { credentials: { httpBasicAuth: { id: '2', name: 'Other' } } },
					});

					await fireEvent.click(getByTestId('node-version-change-undo'));

					expect(workflowDocumentStore.getNodeByName(httpNode.name)?.credentials).toBeUndefined();
				});

				it('shows the parameters of the version the node went back to', async () => {
					const { findAllByTestId, getByTestId } = await renderAndUpdate();
					await fireEvent.click(getByTestId('node-version-change-undo'));

					await waitFor(async () => {
						const [parameters] = await findAllByTestId('parameters-stub');
						expect(parameters).toHaveAttribute('data-names', 'url,timeout');
						expect(JSON.parse(parameters.getAttribute('data-values') ?? '')).toEqual(v1Parameters);
					});
				});

				it('does not render the banner again with the old version, as an awaited revert before the clear would', async () => {
					const renderedVersions: number[] = [];
					const { getByTestId, queryByTestId, workflowDocumentStore } = await renderAndUpdate({
						stubs: { ...pickerStubs, NodeVersionChangeBanner: bannerStub(renderedVersions) },
					});

					await fireEvent.click(getByTestId('node-version-change-undo'));
					await nextTick();

					expect(workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion).toBe(1);
					expect(queryByTestId('node-version-change-undo')).not.toBeInTheDocument();
					// The banner can render again while the save runs, but never with the old version.
					expect(new Set(renderedVersions)).toEqual(new Set([2]));
				});

				it('reverts only the last of two updates', async () => {
					let nextVersion = 2;
					// The first update marks the workflow as changed, so the second one saves first.
					saveCurrentWorkflow.mockResolvedValue(true);
					const { workflowDocumentStore, getByTestId } = await renderAndUpdate({
						nodeTypes: [typeV1, typeV2AndV2Point1],
						stubs: {
							...pickerStubs,
							NodeVersionPicker: defineComponent({
								emits: ['update'],
								setup: (_, { emit }) => {
									return () =>
										h('button', {
											'data-test-id': 'node-version-select',
											onClick: () => emit('update', nextVersion),
										});
								},
							}),
						},
					});
					nextVersion = 2.1;
					await fireEvent.click(getByTestId('node-version-select'));
					await waitFor(() =>
						expect(workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion).toBe(2.1),
					);
					const [firstUpdate] = useHistoryStore().undoStack;

					await fireEvent.click(getByTestId('node-version-change-undo'));

					expect(workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion).toBe(2);
					expect(useHistoryStore().undoStack).toEqual([firstUpdate]);
				});

				it('hides the button while a newer history entry is on top', async () => {
					const { workflowDocumentStore, getByTestId, queryByTestId } = await renderAndUpdate();
					const command = lastCommand();
					const rename = new RenameNodeCommand('A', 'B', 2);
					useHistoryStore().pushCommandToUndo(rename);
					await nextTick();

					expect(getByTestId('node-version-change-banner')).toBeInTheDocument();
					expect(queryByTestId('node-version-change-undo')).not.toBeInTheDocument();

					useHistoryStore().popUndoableToUndo();
					await nextTick();
					await fireEvent.click(getByTestId('node-version-change-undo'));

					expect(workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion).toBe(1);
					expect(useHistoryStore().undoStack).not.toContain(command);
				});

				it('keeps the node and the history when Undo arrives without an entry on top', async () => {
					const { workflowDocumentStore, getByTestId } = await renderAndUpdate({
						stubs: { ...pickerStubs, NodeVersionChangeBanner: bannerStub() },
					});
					const node = workflowDocumentStore.getNodeByName(httpNode.name)!;
					const older = new ChangeNodeVersionCommand(
						httpNode.id,
						node,
						{ ...node, typeVersion: 1.5 },
						[],
						[],
						1,
					);
					useHistoryStore().clearUndoStack();
					useHistoryStore().pushCommandToUndo(older);

					await fireEvent.click(getByTestId('node-version-change-undo'));

					expect(useHistoryStore().undoStack).toEqual([older]);
					expect(node.typeVersion).toBe(2);
					expect(node.parameters).toEqual(v2Parameters);
					expect(useNDVStore(workflowDocumentStore.documentId).nodeVersionChanges).toHaveProperty(
						httpNode.id,
					);
				});

				it('hides the button when the history entry is gone', async () => {
					const { getByTestId, queryByTestId } = await renderAndUpdate();
					useHistoryStore().clearUndoStack();
					await nextTick();

					expect(getByTestId('node-version-change-banner')).toBeInTheDocument();
					expect(queryByTestId('node-version-change-undo')).not.toBeInTheDocument();
				});

				it('hides the button when the canvas turns read-only after the update', async () => {
					const { getByTestId, queryByTestId, rerender } = await renderAndUpdate();
					expect(getByTestId('node-version-change-undo')).toBeInTheDocument();

					await rerender({ readOnly: true });

					expect(getByTestId('node-version-change-banner')).toBeInTheDocument();
					expect(queryByTestId('node-version-change-undo')).not.toBeInTheDocument();
				});

				it('keeps the node and the history entry when Undo arrives on a canvas that turned read-only', async () => {
					const { workflowDocumentStore, getByTestId, rerender } = await renderAndUpdate({
						stubs: { ...pickerStubs, NodeVersionChangeBanner: bannerStub() },
					});
					const command = lastCommand();
					await rerender({ readOnly: true });

					await fireEvent.click(getByTestId('node-version-change-undo'));

					expect(useHistoryStore().undoStack).toEqual([command]);
					expect(workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion).toBe(2);
					expect(useNDVStore(workflowDocumentStore.documentId).nodeVersionChanges).toHaveProperty(
						httpNode.id,
					);
				});

				it('adds no history entry for a move off a deprecated version, so Undo cannot bring it back', async () => {
					const { workflowDocumentStore, getByTestId, queryByTestId } = await renderAndUpdate({
						nodeTypes: [{ ...typeV1, deprecated: true }, typeV2],
						beforeMount: () => {
							// An older step could write the deprecated version's parameters back.
							useHistoryStore().pushCommandToUndo(new RenameNodeCommand('C', 'D', Date.now()));
							useHistoryStore().pushUndoableToRedo(new RenameNodeCommand('A', 'B', Date.now()));
						},
					});
					const node = () => workflowDocumentStore.getNodeByName(httpNode.name);
					// Wait for the save after the move, which also hides Undo while it runs.
					await waitFor(() =>
						expect(getByTestId('node-version-select')).toHaveAttribute('data-disabled', 'false'),
					);

					expect(node()?.typeVersion).toBe(2);
					expect(getByTestId('node-version-change-banner')).toBeInTheDocument();
					expect(queryByTestId('node-version-change-undo')).not.toBeInTheDocument();
					expect(useHistoryStore().redoStack).toEqual([]);
					expect(useHistoryStore().undoStack).toEqual([]);

					let undo = async () => {};
					render(
						defineComponent({
							setup() {
								({ undo } = useHistoryHelper(
									{ name: 'fake-route', meta: {} } as unknown as RouteLocationNormalizedLoaded,
									ref(workflowDocumentStore.documentId),
								));
								return () => null;
							},
						}),
					);
					await undo();

					expect(node()?.typeVersion).toBe(2);
				});

				it('goes back from a deprecated version, where the picker is disabled', async () => {
					const { workflowDocumentStore, getByTestId } = await renderAndUpdate({
						nodeTypes: [typeV1, { ...typeV2, deprecated: true }],
					});
					expect(getByTestId('node-version-select')).toHaveAttribute('data-disabled', 'true');

					await fireEvent.click(getByTestId('node-version-change-undo'));

					expect(workflowDocumentStore.getNodeByName(httpNode.name)?.typeVersion).toBe(1);
				});
			});

			it('counts the outputs that depend on a parameter of that version', async () => {
				const { workflowDocumentStore } = await renderAndUpdate({
					nodeTypes: [
						{ ...typeV1, outputs: ['main', 'main'] },
						{
							...typeV2,
							outputs: "={{ Array.from({ length: $parameter.count }, () => 'main') }}",
							properties: [
								...typeV2.properties,
								{ displayName: 'Count', name: 'count', type: 'number', default: 1 },
							],
						} as INodeTypeDescription,
					],
					nodes: [otherNode('A'), otherNode('B')],
					connections: { [httpNode.name]: twoOutputs() },
				});

				expect(workflowDocumentStore.connectionsBySourceNode[httpNode.name]).toEqual({
					main: [[main('A')], []],
				});
			});

			it('removes the connection that the port filter of that version excludes', async () => {
				const { workflowDocumentStore, getByTestId } = await renderAndUpdate({
					nodeTypes: [
						typeV1,
						{
							...typeV2,
							outputs: [{ type: 'main', filter: { nodes: ['n8n-nodes-base.other'] } }],
						} as INodeTypeDescription,
					],
					nodes: [otherNode('A')],
					connections: { [httpNode.name]: { main: [[main('A')]] } },
				});

				expect(workflowDocumentStore.connectionsBySourceNode[httpNode.name]).toEqual({
					main: [[]],
				});
				expect(
					getByTestId('node-version-change-connections').querySelector('summary'),
				).toHaveTextContent('1 connection removed');
			});

			it('removes the connection that moves between an output and the error output', async () => {
				const { workflowDocumentStore, getByTestId } = await renderAndUpdate({
					node: { ...nodeOnVersion(1), onError: 'continueErrorOutput' },
					nodeTypes: [{ ...typeV1, outputs: ['main', 'main'] }, typeV2],
					nodes: [otherNode('A'), otherNode('B'), otherNode('C')],
					connections: { [httpNode.name]: { main: [[main('A')], [main('B')], [main('C')]] } },
				});

				// Output 1 is the error output on the new version, and the old error output is gone.
				expect(workflowDocumentStore.connectionsBySourceNode[httpNode.name]).toEqual({
					main: [[main('A')], [], []],
				});
				expect(
					getByTestId('node-version-change-connections').querySelector('summary'),
				).toHaveTextContent('2 connections removed');
			});

			it('keeps the connections when the outputs of that version cannot be read', async () => {
				const { workflowDocumentStore, queryByTestId } = await renderAndUpdate({
					nodeTypes: [
						{ ...typeV1, outputs: ['main', 'main'] },
						{
							...typeV2,
							outputs: '={{ (() => { throw new Error("x") })() }}',
						} as INodeTypeDescription,
					],
					nodes: [otherNode('A'), otherNode('B')],
					connections: { [httpNode.name]: twoOutputs() },
				});

				expect(workflowDocumentStore.connectionsBySourceNode[httpNode.name]).toEqual(twoOutputs());
				expect(queryByTestId('node-version-change-connections')).not.toBeInTheDocument();
			});

			it('keeps the connections that fit the version', async () => {
				const connections = {
					A: { main: [[main(httpNode.name)]] },
					[httpNode.name]: { main: [[main('B')]] },
				};
				const { workflowDocumentStore, queryByTestId } = await renderAndUpdate({
					nodes: [otherNode('A'), otherNode('B')],
					connections: structuredClone(connections),
				});

				expect(workflowDocumentStore.connectionsBySourceNode).toEqual(connections);
				expect(queryByTestId('node-version-change-connections')).not.toBeInTheDocument();
			});

			it('removes the connection into an input that the version does not have', async () => {
				const { workflowDocumentStore } = await renderAndUpdate({
					nodeTypes: [{ ...typeV1, inputs: ['main', 'main'] }, typeV2],
					nodes: [otherNode('A'), otherNode('B')],
					connections: {
						A: { main: [[main(httpNode.name, 0)]] },
						B: { main: [[main(httpNode.name, 1)]] },
					},
				});

				expect(workflowDocumentStore.connectionsBySourceNode).toEqual({
					A: { main: [[main(httpNode.name, 0)]] },
					B: { main: [[]] },
				});
			});

			it('names the credential that the version does not use', async () => {
				const track = vi.spyOn(useTelemetry(), 'track');
				const { getByTestId, workflowDocumentStore } = await renderAndUpdate({
					node: {
						...nodeOnVersion(1),
						credentials: { httpBasicAuth: { id: '1', name: 'My Basic Auth' } },
					},
					nodeTypes: [
						{
							...typeV1,
							credentials: [{ name: 'httpBasicAuth', displayOptions: { show: { timeout: [10] } } }],
						},
						typeV2,
					],
				});

				expect(getByTestId('node-version-change-unused-credential')).toHaveTextContent(
					'The credential My Basic Auth is no longer used by this node.',
				);
				expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.WORKFLOW.USER_CHANGED_NODE_VERSION, {
					workflow_id: workflowDocumentStore.workflowId,
					push_ref: 'pushRef',
					node_id: httpNode.id,
					node_type: httpNode.type,
					from_version: 1,
					to_version: 2,
					set_aside_count: 0,
					changed_default_count: 1,
					removed_connection_count: 0,
					credential_dropped: true,
				});
			});

			it('does not track a dropped credential that the node keeps with its authentication', async () => {
				const track = vi.spyOn(useTelemetry(), 'track');
				const credential = {
					name: 'httpBasicAuth',
					displayOptions: { show: { timeout: [10] } },
				};
				const genericAuthType = {
					displayName: 'Generic Auth Type',
					name: 'genericAuthType',
					type: 'string' as const,
					default: '',
				};
				const node = nodeOnVersion(1);
				const { workflowDocumentStore, queryByTestId } = await renderAndUpdate({
					node: {
						...node,
						parameters: { ...node.parameters, genericAuthType: 'httpHeaderAuth' },
						credentials: { httpBasicAuth: { id: '1', name: 'My Basic Auth' } },
					},
					nodeTypes: [
						{
							...typeV1,
							credentials: [credential],
							properties: [...typeV1.properties, genericAuthType],
						},
						{
							...typeV2,
							credentials: [credential],
							properties: [...typeV2.properties, genericAuthType],
						},
					],
				});

				expect(
					useNDVStore(workflowDocumentStore.documentId).nodeVersionChanges[httpNode.id]
						.droppedCredentials,
				).toEqual(['httpBasicAuth']);
				expect(queryByTestId('node-version-change-unused-credential')).not.toBeInTheDocument();
				expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.WORKFLOW.USER_CHANGED_NODE_VERSION, {
					workflow_id: workflowDocumentStore.workflowId,
					push_ref: 'pushRef',
					node_id: httpNode.id,
					node_type: httpNode.type,
					from_version: 1,
					to_version: 2,
					set_aside_count: 0,
					changed_default_count: 1,
					removed_connection_count: 0,
					credential_dropped: false,
				});
			});

			it('reports the required credential of that version', async () => {
				const { workflowDocumentStore } = await renderAndUpdate({
					nodeTypes: [typeV1, { ...typeV2, credentials: [{ name: 'testApi', required: true }] }],
				});

				const node = workflowDocumentStore.getNodeByName(httpNode.name);
				expect(Object.keys(node?.issues?.credentials ?? {})).toEqual(['testApi']);
			});

			it('reports the required input of that version', async () => {
				const { workflowDocumentStore } = await renderAndUpdate({
					nodeTypes: [
						typeV1,
						{ ...typeV2, inputs: ['main', { type: 'ai_languageModel', required: true }] },
					],
				});

				const node = workflowDocumentStore.getNodeByName(httpNode.name);
				expect(Object.keys(node?.issues?.input ?? {})).toEqual(['ai_languageModel']);
			});

			it('reports the required input of a node that lost its connection', async () => {
				const agentType = {
					...httpNodeType,
					name: 'n8n-nodes-base.agent',
					version: 1,
					inputs: ['main', { type: 'ai_tool', required: true }],
				} as INodeTypeDescription;
				const { workflowDocumentStore } = await renderAndUpdate({
					nodeTypes: [{ ...typeV1, outputs: ['ai_tool'] }, typeV2, agentType],
					nodes: [createTestNode({ name: 'Agent', type: agentType.name, typeVersion: 1 })],
					connections: {
						[httpNode.name]: { ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]] },
					},
				});
				await nextTick();

				const agent = workflowDocumentStore.getNodeByName('Agent');
				expect(Object.keys(agent?.issues?.input ?? {})).toEqual(['ai_tool']);
			});
		});

		describe('a node on a deprecated version', () => {
			const deprecatedV1 = { ...typeV1, deprecated: true as const };
			const readOnlyStub = {
				ParameterInputList: {
					props: ['isReadOnly'],
					template: '<div data-test-id="parameters-stub" :data-read-only="isReadOnly" />',
				},
			};
			const renderDeprecated = (nodeTypes: INodeTypeDescription[], options: RenderOptions = {}) =>
				renderVersioned({ nodeTypes, stubs: { ...pickerStubs, ...readOnlyStub }, ...options });

			it('keeps the parameters locked but lets the node move to a supported version', async () => {
				const { findByTestId, findAllByTestId } = renderDeprecated([deprecatedV1, typeV2]);

				expect(await findByTestId('node-version-select')).toHaveAttribute('data-disabled', 'false');
				expect(
					new Set(
						(await findAllByTestId('parameters-stub')).map((el) =>
							el.getAttribute('data-read-only'),
						),
					),
				).toEqual(new Set(['true']));
				expect(await findByTestId('node-deprecated-notice')).toHaveTextContent(
					'This version is deprecated and can no longer be edited. Move the node to a supported version in the Settings tab.',
				);
			});

			it('locks the picker and keeps the node notice when every version is deprecated', async () => {
				const { findByTestId } = renderDeprecated([deprecatedV1, { ...typeV2, deprecated: true }]);

				expect(await findByTestId('node-version-select')).toHaveAttribute('data-disabled', 'true');
				expect(await findByTestId('node-deprecated-notice')).toHaveTextContent(
					'This node is deprecated and can no longer be edited.',
				);
			});

			it('asks to move the node even when the version names a replacement node', async () => {
				const codeType = {
					...httpNodeType,
					name: 'n8n-nodes-base.code',
					displayName: 'Code',
				} as INodeTypeDescription;
				const { findByTestId } = renderDeprecated([
					{ ...deprecatedV1, replacedByNodeType: 'n8n-nodes-base.code' },
					typeV2,
					codeType,
				]);

				expect(await findByTestId('node-deprecated-notice')).toHaveTextContent(
					'This version is deprecated and can no longer be edited. Move the node to a supported version in the Settings tab.',
				);
			});

			it('locks the picker and keeps the node notice on a read-only canvas', async () => {
				const { findByTestId } = renderDeprecated([deprecatedV1, typeV2], {
					props: { readOnly: true },
				});

				expect(await findByTestId('node-version-select')).toHaveAttribute('data-disabled', 'true');
				expect(await findByTestId('node-deprecated-notice')).toHaveTextContent(
					'This node is deprecated and can no longer be edited.',
				);
			});

			it('uses the default version of the newest description as latest', async () => {
				const { findByTestId } = renderDeprecated([
					{ ...deprecatedV1, defaultVersion: 1.5 },
					versionedType(1.5, { defaultVersion: 2 }),
					versionedType(2, { defaultVersion: 2 }),
				]);

				expect(await findByTestId('node-version-select')).toHaveAttribute('data-latest', '2');
			});

			it('keeps the node notice when the flag is off', async () => {
				versionPickerFlag.enabled = false;
				const { findByTestId } = renderDeprecated([deprecatedV1, typeV2]);

				expect(await findByTestId('node-deprecated-notice')).toHaveTextContent(
					'This node is deprecated and can no longer be edited.',
				);
			});
		});

		describe('Settings tab dot', () => {
			const dot = async (options: RenderOptions = {}) => {
				const { findByTestId } = renderVersioned({ stubs: {}, ...options });
				return (await findByTestId('tab-settings')).querySelector('.notification');
			};

			it('shows when the user can update the node to a newer version', async () => {
				expect(await dot()).toBeInTheDocument();
			});

			it('does not show when the flag is off', async () => {
				versionPickerFlag.enabled = false;

				expect(await dot()).toBeNull();
			});

			it('does not show when the node is on the latest version', async () => {
				expect(await dot({ node: nodeOnVersion(2) })).toBeNull();
			});

			it('does not show on a read-only canvas', async () => {
				expect(await dot({ props: { readOnly: true } })).toBeNull();
			});

			it('does not show when the node is above the default version', async () => {
				expect(
					await dot({
						node: nodeOnVersion(2),
						nodeTypes: [
							versionedType(1, { defaultVersion: 1 }),
							versionedType(2, { defaultVersion: 1 }),
						],
					}),
				).toBeNull();
			});

			it('shows on a deprecated version that can move to a supported one', async () => {
				expect(
					await dot({ nodeTypes: [{ ...typeV1, deprecated: true }, typeV2] }),
				).toBeInTheDocument();
			});

			it('does not show when every newer version is deprecated', async () => {
				expect(
					await dot({
						nodeTypes: [
							{ ...typeV1, deprecated: true },
							{ ...typeV2, deprecated: true },
						],
					}),
				).toBeNull();
			});

			it('does not show when the only newer version is hidden', async () => {
				expect(
					await dot({
						node: nodeOnVersion(2),
						nodeTypes: [
							versionedType(1, { defaultVersion: 3 }),
							versionedType(2, { defaultVersion: 3 }),
							versionedType(3, { defaultVersion: 3, hidden: true }),
						],
					}),
				).toBeNull();
			});
		});
	});
});
