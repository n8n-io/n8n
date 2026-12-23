import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, onMounted, watchEffect } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { AI_GATEWAY_MANAGED_TAG, type McpRegistryServerResponse } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { NodeConnectionTypes, type INodeTypeDescription } from 'n8n-workflow';

import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';

import { mockRestrictedNodeTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { getNewWorkflowData, getWorkflow } from '@/app/api/workflows';
import { VIEWS } from '@n8n/frontend-constants/views';
import { AI_MCP_TOOL_NODE_TYPE } from '@/app/constants/nodeTypes';
import { SAMPLE_SUBWORKFLOW_TRIGGER_ID } from '@/app/constants/samples';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import type {
	ToolConnectionItem,
	WorkflowConnectionItem,
} from '@/features/shared/toolsConnection/types';
import type { IWorkflowDb } from '@/Interface';

import type { ToolPickerMode } from '../components/AgentCapabilitiesSection.types';
import AgentToolsConnectionModalWrapper from '../components/AgentToolsConnectionModalWrapper.vue';
import type { AgentToolConfigData } from '../components/AgentToolConfigContent.vue';
import type { ToolGuardrailsWiring } from '../components/AgentToolGuardrailsSection.vue';
import { AGENT_GUARDRAIL_MODAL_KEY } from '../constants';
import type { AgentJsonMcpServerConfig, AgentJsonToolRef } from '../types';

const showMessageMock = vi.fn();
const showErrorMock = vi.fn();
const routerResolveMock = vi.hoisted(() => vi.fn(() => ({ href: '/workflow/new-workflow-id' })));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showError: showErrorMock,
		showMessage: showMessageMock,
		showToast: vi.fn(),
	}),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ resolve: routerResolveMock }),
}));

vi.mock('@/app/api/workflows', () => ({
	getWorkflow: vi.fn(),
	getNewWorkflowData: vi.fn(),
}));

const getCrossProjectCallableWorkflowsMock = vi.hoisted(() =>
	vi.fn().mockResolvedValue([] as unknown[]),
);
vi.mock('../attachableWorkflows.api', () => ({
	getCrossProjectCallableWorkflows: getCrossProjectCallableWorkflowsMock,
}));

const { discoverMcpConnectionMock, fetchMcpRegistryCatalogMock } = vi.hoisted(() => ({
	discoverMcpConnectionMock: vi.fn(),
	fetchMcpRegistryCatalogMock: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/features/shared/toolsConnection/mcpRegistry.api', () => ({
	discoverMcpConnection: discoverMcpConnectionMock,
	fetchMcpRegistryCatalog: fetchMcpRegistryCatalogMock,
}));

const getWorkflowMock = vi.mocked(getWorkflow);

vi.mock('virtual:node-popularity-data', () => ({
	default: [
		{ id: 'n8n-nodes-base.slack', popularity: 100 },
		{ id: 'toolWikipedia', popularity: 40 },
	],
}));

vi.mock('@/app/utils/nodeIcon', () => ({
	getNodeIconSource: () => undefined,
}));

const uuidMockState = vi.hoisted(() => ({ counter: 0 }));
vi.mock('uuid', () => ({ v4: () => `mock-uuid-${++uuidMockState.counter}` }));

const installNodeMock = vi.hoisted(() => vi.fn());
vi.mock('@/features/settings/communityNodes/composables/useInstallNode', () => ({
	useInstallNode: () => ({ installNode: installNodeMock, loading: { value: false } }),
}));

const filterAndSearchNodesMock = vi.hoisted(() => vi.fn(() => [] as unknown[]));
vi.mock('@/features/shared/nodeCreator/nodeCreator.utils', async () => {
	const actual = await vi.importActual<
		typeof import('@/features/shared/nodeCreator/nodeCreator.utils')
	>('@/features/shared/nodeCreator/nodeCreator.utils');
	return { ...actual, filterAndSearchNodes: filterAndSearchNodesMock };
});

/** Uninstalled verified community node, as the previews catalog exposes it. */
const COMMUNITY_PREVIEW: INodeTypeDescription = {
	displayName: 'Firecrawl',
	name: 'n8n-nodes-firecrawl-preview.firecrawlTool',
	group: ['output'],
	version: 1,
	description: 'Scrape sites into markdown',
	defaults: { name: 'Firecrawl' },
	inputs: [],
	outputs: [{ type: NodeConnectionTypes.AiTool }],
	properties: [],
	credentials: [],
};

const COMMUNITY_INSTALLED: INodeTypeDescription = {
	...COMMUNITY_PREVIEW,
	name: 'n8n-nodes-firecrawl.firecrawlTool',
};

const SLACK: INodeTypeDescription = {
	displayName: 'Slack',
	name: 'n8n-nodes-base.slack',
	group: ['output'],
	version: 1,
	description: 'Send messages to Slack',
	defaults: { name: 'Slack' },
	inputs: [],
	outputs: [{ type: NodeConnectionTypes.AiTool }],
	properties: [],
	credentials: [{ name: 'slackApi', required: true }],
};

const WIKIPEDIA: INodeTypeDescription = {
	...SLACK,
	displayName: 'Wikipedia',
	name: 'toolWikipedia',
	description: 'Search Wikipedia',
	defaults: { name: 'Wikipedia' },
	properties: [{ displayName: 'Notice', name: 'notice', type: 'notice', default: '' }],
	credentials: [],
};

const MCP_TOOL: INodeTypeDescription = {
	...SLACK,
	displayName: 'GitHub MCP',
	name: AI_MCP_TOOL_NODE_TYPE,
	description: 'Connect to an MCP server',
	defaults: { name: 'GitHub MCP' },
	credentials: [],
};

let modalAttrs: Record<string, unknown> = {};
let multiStepAttrs: Record<string, unknown> = {};
let configFormData: AgentToolConfigData | null = null;
let configuredResult: AgentJsonToolRef | AgentJsonMcpServerConfig | null = null;
/** Node types for which the form stub reports `update:restricted`. Other forms emit nothing, like the registry form. */
const restrictedFormNodeTypes = new Set<string>();

const AgentModalMultiStepStub = defineComponent({
	name: 'AgentModalMultiStep',
	inheritAttrs: false,
	props: {
		open: Boolean,
		step: String,
		title: String,
		showBack: Boolean,
		showFooter: Boolean,
	},
	emits: ['update:open', 'update:title', 'back', 'interactOutside'],
	setup(props, { attrs }) {
		watchEffect(() => {
			multiStepAttrs = { ...attrs, ...props };
		});
		return {};
	},
	template: `
		<section v-if="open" data-test-id="agent-modal-multi-step" :data-step="step">
			<header>
				<button v-if="showBack" data-test-id="agent-modal-back" @click="$emit('back')" />
				<slot name="titlePrefix" />
				<span>{{ title }}</span>
			</header>
			<slot />
			<footer v-if="showFooter">
				<slot name="footerLeft" />
				<slot name="footerActions" />
				<slot name="footer" />
			</footer>
		</section>
	`,
});

const AgentToolConfigFormStub = defineComponent({
	name: 'AgentToolConfigForm',
	props: ['data'],
	emits: ['update:restricted', 'open-guardrail'],
	setup(props, { emit, expose }) {
		watchEffect(() => {
			configFormData = props.data as AgentToolConfigData;
		});
		onMounted(() => {
			const data = props.data as AgentToolConfigData;
			if (
				data.kind !== 'mcpServer' &&
				data.kind !== 'registryMcpServer' &&
				data.toolRef.type === 'node' &&
				restrictedFormNodeTypes.has(data.toolRef.node.nodeType)
			) {
				emit('update:restricted', true);
			}
		});
		expose({
			getToolDraft: () => ('toolRef' in props.data ? props.data.toolRef : undefined),
			confirm: () => {
				const data = props.data as AgentToolConfigData;
				const result =
					configuredResult ??
					(data.kind === 'mcpServer' || data.kind === 'registryMcpServer'
						? data.mcpServer
						: data.toolRef);
				if (data.kind === 'mcpServer' || data.kind === 'registryMcpServer') {
					data.onConfirm(result as AgentJsonMcpServerConfig);
				} else {
					data.onConfirm(result as AgentJsonToolRef);
				}
				return true;
			},
			remove: () => (props.data as AgentToolConfigData).onRemove?.(),
			changeTitle: vi.fn(),
			saveDisabled: false,
			titleError: '',
		});
		return {};
	},
	template: `
		<div data-test-id="agent-tool-config-form-stub">
			<button
				data-test-id="stub-open-guardrail"
				@click="$emit('open-guardrail', { guardrail: null, kind: 'keywords' })"
			/>
		</div>
	`,
});

const ToolsConnectionModalStub = defineComponent({
	name: 'ToolsConnectionModal',
	inheritAttrs: false,
	props: {
		persistentScrollbar: Boolean,
	},
	setup(props, { attrs }) {
		watchEffect(() => {
			modalAttrs = { ...attrs, ...props };
		});
		return {};
	},
	template:
		'<div data-test-id="tools-connection-modal-stub"><slot name="suggestion-footer" /></div>',
});

const McpRegistrySuggestionFooterStub = defineComponent({
	name: 'McpRegistrySuggestionFooter',
	props: ['prompt', 'action'],
	template: '<div><span>{{ prompt }}</span><span>{{ action }}</span></div>',
});

function getItems(): ToolConnectionItem[] {
	return (modalAttrs.items as ToolConnectionItem[] | undefined) ?? [];
}

function emitConnect(item: ToolConnectionItem) {
	const listener = modalAttrs.onConnect;
	if (typeof listener !== 'function') throw new Error('Missing onConnect');
	(listener as (item: ToolConnectionItem) => void)(item);
}

function emitSelectCredential(item: ToolConnectionItem, authType: string, credentialId: string) {
	const listener = modalAttrs.onSelectCredential;
	if (typeof listener !== 'function') throw new Error('Missing onSelectCredential');
	(listener as (item: ToolConnectionItem, authType: string, credentialId: string) => void)(
		item,
		authType,
		credentialId,
	);
}

function emitOpenDetail(item: ToolConnectionItem) {
	const listener = modalAttrs.onOpenDetail;
	if (typeof listener !== 'function') throw new Error('Missing onOpenDetail');
	(listener as (item: ToolConnectionItem) => void)(item);
}

function emitSearch(query: string) {
	const listener = modalAttrs['onUpdate:searchQuery'] ?? modalAttrs['onUpdate:search-query'];
	if (typeof listener !== 'function') throw new Error('Missing onUpdate:searchQuery');
	(listener as (value: string) => void)(query);
}

function emitCreateWorkflow() {
	const listener = modalAttrs.onCreate;
	if (typeof listener !== 'function') throw new Error('Missing onCreate');
	(listener as () => void)();
}

const MODAL_NAME = 'agentToolsModal';
const PROJECT_ID = 'project-1';

const renderComponent = createComponentRenderer(AgentToolsConnectionModalWrapper, {
	global: {
		stubs: {
			AgentModalMultiStep: AgentModalMultiStepStub,
			AgentRegistryMcpConfigForm: AgentToolConfigFormStub,
			AgentToolConfigForm: AgentToolConfigFormStub,
			ToolsConnectionModal: ToolsConnectionModalStub,
			McpRegistrySuggestionFooter: McpRegistrySuggestionFooterStub,
		},
	},
});

describe('AgentToolsConnectionModalWrapper', () => {
	let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
	let uiStore: ReturnType<typeof mockedStore<typeof useUIStore>>;
	let workflowsListStore: ReturnType<typeof mockedStore<typeof useWorkflowsListStore>>;
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;
	let aiGatewayStore: ReturnType<typeof mockedStore<typeof useAiGatewayStore>>;
	let workflowsStore: ReturnType<typeof mockedStore<typeof useWorkflowsStore>>;
	let windowOpenMock: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.clearAllMocks();
		uuidMockState.counter = 0;
		modalAttrs = {};
		multiStepAttrs = {};
		configFormData = null;
		configuredResult = null;
		restrictedFormNodeTypes.clear();
		fetchMcpRegistryCatalogMock.mockResolvedValue([]);
		createTestingPinia({ stubActions: false });

		nodeTypesStore = mockedStore(useNodeTypesStore);
		uiStore = mockedStore(useUIStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		settingsStore = mockedStore(useSettingsStore);
		aiGatewayStore = mockedStore(useAiGatewayStore);

		// The gateway is off by default, so the n8n Connect section stays out of
		// the way of the tests that do not opt into it.
		settingsStore.isAiGatewayEnabled = false;
		aiGatewayStore.isNodeSupported = vi.fn().mockReturnValue(false);
		aiGatewayStore.isNodeTypeVersionSupported = vi.fn().mockReturnValue(true);
		aiGatewayStore.isCredentialTypeSupported = vi.fn().mockReturnValue(false);
		nodeTypesStore.getNodeVersions = vi.fn().mockReturnValue([1]);
		// The node types are in the store by default. The node types tests below empty it.
		nodeTypesStore.hasNodeTypes = true;
		nodeTypesStore.loadNodeTypesIfNotLoaded = vi.fn().mockResolvedValue(undefined);
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.fetchCredentialTypes = vi.fn().mockResolvedValue(undefined);
		credentialsStore.fetchAllCredentials = vi.fn().mockResolvedValue([]);
		credentialsStore.fetchUsableCredentials = vi.fn().mockResolvedValue([]);

		workflowsStore = mockedStore(useWorkflowsStore);
		mockedStore(useProjectsStore).myProjects = [
			{
				id: PROJECT_ID,
				scopes: ['workflow:create'],
			},
		] as never;
		mockedStore(useSourceControlStore).preferences = { branchReadOnly: false } as never;

		nodeTypesStore.getNodeType = vi.fn().mockImplementation((name: string) => {
			if (name === SLACK.name) return SLACK;
			if (name === WIKIPEDIA.name) return WIKIPEDIA;
			return null;
		});
		nodeTypesStore.visibleNodeTypesByOutputConnectionTypeNames = {
			[NodeConnectionTypes.AiTool]: [SLACK.name, WIKIPEDIA.name],
		};
		workflowsListStore.searchWorkflows = vi.fn().mockResolvedValue([]);
		getCrossProjectCallableWorkflowsMock.mockResolvedValue([]);
		workflowsStore.createNewWorkflow.mockReset();
		vi.mocked(getNewWorkflowData).mockResolvedValue({ name: 'My workflow' });
		mockedStore(useUsersStore).isAdminOrOwner = true;

		uiStore.modalStateById = {
			[MODAL_NAME]: { open: true, data: {} },
			agentToolConfigModal: { open: false },
		};
		uiStore.closeModal = vi.fn();
		uiStore.openModalWithData = vi.fn();
		showMessageMock.mockReset();
		showErrorMock.mockReset();
		routerResolveMock.mockReset().mockReturnValue({ href: '/workflow/new-workflow-id' });
		windowOpenMock = vi.spyOn(window, 'open').mockImplementation(() => null);
		installNodeMock.mockReset().mockResolvedValue({ success: true });
		filterAndSearchNodesMock.mockReset().mockReturnValue([]);
	});

	/** The previews catalog lists the community tool; `installed` says whether its package is on the instance. */
	function mockCommunityPreviewCatalog({ installed = true } = {}) {
		nodeTypesStore.getNodeType = vi
			.fn()
			.mockImplementation((name: string) =>
				installed && name === COMMUNITY_INSTALLED.name ? COMMUNITY_INSTALLED : null,
			);
		nodeTypesStore.communityNodeType = vi.fn().mockReturnValue({
			nodeDescription: COMMUNITY_PREVIEW,
			packageName: 'n8n-nodes-firecrawl',
			isOfficialNode: true,
		});
		nodeTypesStore.visibleNodeTypesByOutputConnectionTypeNames = {
			[NodeConnectionTypes.AiTool]: [COMMUNITY_PREVIEW.name],
		};
	}

	function toolRef(nodeType: string): Extract<AgentJsonToolRef, { type: 'node' }> {
		return {
			type: 'node',
			name: nodeType,
			node: {
				nodeType,
				nodeTypeVersion: 1,
				credentials: { slackApi: { id: 'c', name: 'cred' } },
				nodeParameters: {},
			},
		};
	}

	function render(
		tools: AgentJsonToolRef[] = [],
		onConfirm = vi.fn(),
		mcpServers: AgentJsonMcpServerConfig[] = [],
		projectId = PROJECT_ID,
		mode: ToolPickerMode = 'tools',
		guardrails?: ToolGuardrailsWiring,
		resumeToolRef?: AgentJsonToolRef,
		takeWorkflowToolDraft?: InstanceType<
			typeof AgentToolsConnectionModalWrapper
		>['$props']['data']['takeWorkflowToolDraft'],
	) {
		return renderComponent({
			props: {
				modalName: MODAL_NAME,
				data: {
					tools,
					mcpServers,
					onConfirm,
					projectId,
					mode,
					...(guardrails ? { guardrails } : {}),
					...(resumeToolRef ? { resumeToolRef } : {}),
					takeWorkflowToolDraft,
				},
			},
		});
	}

	function getConfigData(): AgentToolConfigData {
		if (!configFormData) throw new Error('The configure step is not open');
		return configFormData;
	}

	async function saveConfiguration(
		result?: AgentJsonToolRef | AgentJsonMcpServerConfig,
	): Promise<void> {
		configuredResult = result ?? null;
		const button = document.querySelector('[data-testid="agent-tool-config-save"]');
		if (!(button instanceof HTMLButtonElement)) throw new Error('Missing Save button');
		button.click();
		await flushPromises();
	}

	async function removeConfiguration(): Promise<void> {
		const button = document.querySelector('[data-testid="agent-tool-config-remove"]');
		if (!(button instanceof HTMLButtonElement)) throw new Error('Missing Remove button');
		button.click();
		await flushPromises();
	}

	it('configures the suggestion footer copy', () => {
		const { getByText } = render();

		expect(getByText('Need another capability?')).toBeInTheDocument();
		expect(getByText('Suggest a tool')).toBeInTheDocument();
		expect(modalAttrs.persistentScrollbar ?? modalAttrs['persistent-scrollbar']).toBe(true);
		expect(modalAttrs.groupSearchResults ?? modalAttrs['group-search-results']).toBe(true);
	});

	it('shows the loading screen until the project credentials are fetched', async () => {
		const credentialsStore = mockedStore(useCredentialsStore);
		let resolveFetch: (value: []) => void = () => {};
		credentialsStore.fetchUsableCredentials = vi.fn().mockReturnValue(
			new Promise((resolve) => {
				resolveFetch = resolve;
			}),
		);
		render();
		await nextTick();

		expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({ projectId: PROJECT_ID });
		expect(modalAttrs.loading).toBe(true);

		resolveFetch([]);
		await flushPromises();

		expect(modalAttrs.loading).toBe(false);
	});

	it('stops loading when the project credentials fetch fails', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		mockedStore(useCredentialsStore).fetchUsableCredentials = vi
			.fn()
			.mockRejectedValue(new Error('Network error'));
		render();

		await flushPromises();

		expect(modalAttrs.loading).toBe(false);
	});

	it('refreshes credentials already fetched for the project without the loading screen', () => {
		const credentialsStore = mockedStore(useCredentialsStore);
		credentialsStore.hasUsableCredentialsForScope = vi.fn().mockReturnValue(true);
		credentialsStore.fetchUsableCredentials = vi.fn().mockReturnValue(new Promise(() => {}));
		render();

		expect(credentialsStore.hasUsableCredentialsForScope).toHaveBeenCalledWith({
			projectId: PROJECT_ID,
		});
		expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledTimes(1);
		expect(modalAttrs.loading).toBe(false);
	});

	it('shows the loading screen until the node types are loaded', async () => {
		nodeTypesStore.hasNodeTypes = false;
		const { promise, resolve } = Promise.withResolvers<void>();
		nodeTypesStore.loadNodeTypesIfNotLoaded = vi.fn().mockReturnValue(promise);
		render();
		await flushPromises();

		expect(nodeTypesStore.loadNodeTypesIfNotLoaded).toHaveBeenCalled();
		expect(modalAttrs.loading).toBe(true);

		resolve();
		await flushPromises();

		expect(modalAttrs.loading).toBe(false);
	});

	it('stops loading when the node types fail to load', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		nodeTypesStore.hasNodeTypes = false;
		nodeTypesStore.loadNodeTypesIfNotLoaded = vi.fn().mockRejectedValue(new Error('node types'));
		render();

		await flushPromises();

		expect(modalAttrs.loading).toBe(false);
	});

	it('does not wait for credentials in workflow mode', () => {
		render([], vi.fn(), [], PROJECT_ID, 'workflows');

		expect(modalAttrs.loading).toBe(false);
	});

	// DynamicModalLoader passes `open`/`active`/`mode`/`activeId` on top of the
	// declared props. If those fall through onto ToolsConnectionModal the
	// inherited `open` is always true while mounted and would pin the dialog
	// open, so mount the way the loader does and drive it from the store.
	it('does not forward inherited loader attributes to the picker', async () => {
		renderComponent({
			props: {
				modalName: MODAL_NAME,
				data: { mode: 'tools', tools: [], projectId: PROJECT_ID, onConfirm: vi.fn() },
			},
			attrs: { open: true, active: true, mode: '', activeId: '' },
		});
		await flushPromises();
		expect(modalAttrs.open).toBe(true);
		expect(modalAttrs.active).toBeUndefined();
		expect(modalAttrs.mode).toBeUndefined();
	});

	it('opens configuration as the next step and returns with Back', async () => {
		const { container } = render();
		await flushPromises();
		expect(modalAttrs.open).toBe(true);
		expect(container.querySelector('[data-testid="agent-tool-config-title-icon"]')).toBeNull();

		const slack = getItems().find((item) => item.id === `nodeType:${SLACK.name}`);
		emitConnect(slack!);
		await flushPromises();

		expect(multiStepAttrs.step).toBe('configure');
		expect(container.querySelector('[data-testid="agent-tool-config-title-icon"]')).toBeVisible();
		expect(getConfigData()).toMatchObject({
			toolRef: { type: 'node', node: { nodeType: SLACK.name } },
		});

		const back = document.querySelector('[data-test-id="agent-modal-back"]');
		if (!(back instanceof HTMLButtonElement)) throw new Error('Missing Back button');
		back.click();
		await flushPromises();

		expect(multiStepAttrs.step).toBe('select');
		expect(modalAttrs.open).toBe(true);
	});

	it('puts native and other node tools in the n8n nodes category', async () => {
		const recommended: INodeTypeDescription = {
			...WIKIPEDIA,
			displayName: 'Gmail',
			name: 'n8n-nodes-base.gmail',
			codex: { subcategories: { Tools: ['Recommended Tools'] } },
		};
		nodeTypesStore.getNodeType = vi.fn().mockImplementation((name: string) => {
			if (name === SLACK.name) return SLACK;
			if (name === recommended.name) return recommended;
			return null;
		});
		nodeTypesStore.visibleNodeTypesByOutputConnectionTypeNames = {
			[NodeConnectionTypes.AiTool]: [SLACK.name, recommended.name],
		};

		render();
		await flushPromises();

		const categoryById = new Map(getItems().map((item) => [item.id, item.category]));

		expect(categoryById.get(`nodeType:${SLACK.name}`)).toBe('app-action');
		expect(categoryById.get('nodeType:n8n-nodes-base.gmail')).toBe('app-action');
		expect(modalAttrs.categories).toEqual(['all', 'mcp', 'app-action']);
		expect(getItems().some((item) => item.category === 'workflows')).toBe(false);
	});

	it('shows only workflows in workflow mode', async () => {
		workflowsListStore.searchWorkflows = vi.fn().mockResolvedValue([
			{
				id: 'wf-1',
				name: 'Onboarding',
				isArchived: false,
				nodes: [{ type: 'n8n-nodes-base.executeWorkflowTrigger', name: 'When called' }],
			},
		]);

		render([], vi.fn(), [], PROJECT_ID, 'workflows');
		await flushPromises();

		const workflow = getItems().find((item) => item.id === 'workflow:wf-1');
		expect(workflow?.category).toBe('workflows');
		expect(getItems().every((item) => item.category === 'workflows')).toBe(true);
		expect(modalAttrs.categories).toEqual(['workflows']);
		expect(modalAttrs.title).toBe('Add workflow');
		expect(modalAttrs.searchPlaceholder ?? modalAttrs['search-placeholder']).toBe(
			'Search workflows',
		);
		const createAction = modalAttrs.createAction ?? modalAttrs['create-action'];
		expect(createAction).toMatchObject({
			category: 'workflows',
			label: 'Create workflow',
		});
		expect(createAction).not.toHaveProperty('description');
	});

	it('returns to the configuration step with a new workflow tool draft', async () => {
		const draft = {
			type: 'workflow',
			workflow: 'Send report',
			workflowId: 'wf-1',
			name: 'Send weekly report',
			description: 'Use for weekly reports.',
			allOutputs: true,
		} satisfies AgentJsonToolRef;
		const onConfirm = vi.fn();

		render([], onConfirm, [], PROJECT_ID, 'workflows', undefined, undefined, () => ({ draft }));
		await flushPromises();

		expect(getConfigData()).toMatchObject({ toolRef: draft });
		expect(onConfirm).not.toHaveBeenCalled();

		await saveConfiguration(draft);
		expect(onConfirm).toHaveBeenCalledWith({ tools: [draft], mcpServers: [] });
	});

	it('installs an uninstalled community tool before adding it, and adds the installed type', async () => {
		mockCommunityPreviewCatalog();

		const onConfirm = vi.fn();
		render([], onConfirm);
		await flushPromises();

		const preview = getItems().find((item) => item.id === `nodeType:${COMMUNITY_PREVIEW.name}`);
		expect(preview).toMatchObject({
			category: 'app-action',
			communityPreview: true,
			verified: true,
		});

		emitConnect(preview!);
		await flushPromises();

		expect(installNodeMock).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'verified',
				packageName: 'n8n-nodes-firecrawl',
				nodeType: 'n8n-nodes-firecrawl-preview.firecrawl',
			}),
		);

		expect(getConfigData()).toMatchObject({
			toolRef: { type: 'node', node: { nodeType: COMMUNITY_INSTALLED.name } },
		});
		await saveConfiguration();

		// The tool that gets added is the installed type, not the preview.
		const [{ tools }] = onConfirm.mock.calls[0];
		expect(tools[0].node.nodeType).toBe(COMMUNITY_INSTALLED.name);
	});

	it('does not install a community tool via the row body when the user cannot install', async () => {
		nodeTypesStore.communityNodeType = vi.fn().mockReturnValue({
			nodeDescription: COMMUNITY_PREVIEW,
			packageName: 'n8n-nodes-firecrawl',
			isOfficialNode: true,
		});
		nodeTypesStore.visibleNodeTypesByOutputConnectionTypeNames = {
			[NodeConnectionTypes.AiTool]: [COMMUNITY_PREVIEW.name],
		};
		mockedStore(useUsersStore).isAdminOrOwner = false;

		render();
		await flushPromises();

		const preview = getItems().find((item) => item.id === `nodeType:${COMMUNITY_PREVIEW.name}`);
		expect(preview?.installDisabled).toBe(true);

		emitOpenDetail(preview!);
		await flushPromises();

		expect(installNodeMock).not.toHaveBeenCalled();
	});

	it('surfaces searched community tools that only resolve by their properties name', async () => {
		// The real store normalizes the tool suffix, so match on the package prefix.
		nodeTypesStore.communityNodeType = vi
			.fn()
			.mockImplementation((name: string) =>
				name.startsWith('n8n-nodes-firecrawl')
					? { nodeDescription: COMMUNITY_PREVIEW, isOfficialNode: true }
					: undefined,
			);
		// `key` resolves to nothing; only `properties.name` does.
		filterAndSearchNodesMock.mockReturnValue([
			{ type: 'node', key: 'unresolvable-key', properties: { name: COMMUNITY_PREVIEW.name } },
		]);

		render();
		await flushPromises();

		expect(
			getItems().find((item) => item.id === `nodeType:${COMMUNITY_PREVIEW.name}`),
		).toBeUndefined();

		emitSearch('firecrawl');
		await flushPromises();

		const hit = getItems().find((item) => item.id === `nodeType:${COMMUNITY_PREVIEW.name}`);
		expect(hit).toMatchObject({ category: 'app-action', verified: true });
	});

	it('maps connected tools and keeps the same node type available for duplicates', async () => {
		render([toolRef(SLACK.name)]);
		await flushPromises();

		const items = getItems();
		const connected = items.filter((item) => item.status === 'connected');
		const availableSlack = items.filter(
			(item) =>
				item.status === 'none' && item.kind === 'node' && item.id === `nodeType:${SLACK.name}`,
		);

		expect(connected).toHaveLength(1);
		expect(connected[0].id).toMatch(/^tool:/);
		expect(connected[0].title).toBe(SLACK.name);
		expect(availableSlack).toHaveLength(1);
	});

	it('excludes workflow refs from tool mode and preserves them when a node tool is added', async () => {
		const workflowRef: AgentJsonToolRef = {
			type: 'workflow',
			workflowId: 'workflow-1',
			workflow: 'Daily sales digest',
			name: 'Daily sales digest',
			description: 'Build the daily sales digest',
			allOutputs: false,
		};
		const onConfirm = vi.fn();
		render([workflowRef], onConfirm);
		await flushPromises();

		expect(getItems().some((item) => item.kind === 'workflow')).toBe(false);

		const slack = getItems().find((item) => item.id === `nodeType:${SLACK.name}`);
		emitConnect(slack!);
		await flushPromises();

		const configuredRef = toolRef(SLACK.name);
		await saveConfiguration(configuredRef);

		expect(onConfirm).toHaveBeenCalledWith({
			tools: [workflowRef, configuredRef],
			mcpServers: [],
		});
	});

	it('opens the inline configure step when Add is clicked', async () => {
		const onConfirm = vi.fn();
		render([], onConfirm);
		await flushPromises();

		const slack = getItems().find((item) => item.id === `nodeType:${SLACK.name}`);
		expect(slack).toBeDefined();
		emitConnect(slack!);
		await flushPromises();

		expect(onConfirm).not.toHaveBeenCalled();
		expect(uiStore.openModalWithData).not.toHaveBeenCalled();
		expect(multiStepAttrs.step).toBe('configure');
		expect(getConfigData()).toMatchObject({
			toolRef: { type: 'node', node: { nodeType: SLACK.name } },
		});
	});

	it('uses the configure step for setup-less tools and commits on Save', async () => {
		nodeTypesStore.visibleNodeTypesByOutputConnectionTypeNames = {
			[NodeConnectionTypes.AiTool]: [WIKIPEDIA.name],
		};
		const onConfirm = vi.fn();
		render([], onConfirm);
		await flushPromises();

		const wikipedia = getItems().find((item) => item.id === `nodeType:${WIKIPEDIA.name}`);
		expect(wikipedia).toBeDefined();
		emitConnect(wikipedia!);
		await flushPromises();

		expect(uiStore.openModalWithData).not.toHaveBeenCalled();
		expect(onConfirm).not.toHaveBeenCalled();
		expect(getConfigData()).toMatchObject({
			toolRef: { type: 'node', name: 'Wikipedia' },
		});
		await saveConfiguration();

		expect(onConfirm).toHaveBeenCalledTimes(1);
		const [{ tools }] = onConfirm.mock.calls[0];
		expect(tools).toEqual([
			expect.objectContaining({
				type: 'node',
				name: 'Wikipedia',
				node: {
					nodeType: WIKIPEDIA.name,
					nodeTypeVersion: 1,
					nodeParameters: {},
				},
			}),
		]);
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('adds another instance of a connected node tool instead of overwriting it', async () => {
		const existing = toolRef(SLACK.name);
		const onConfirm = vi.fn();
		render([existing], onConfirm);
		await flushPromises();

		const connected = getItems().find((item) => item.status === 'connected');
		emitConnect(connected!);

		// Activating a connected node-tool row opens configuration for a new
		// instance (fresh ref, empty parameters) — not an edit of the existing one.
		await flushPromises();
		const data = getConfigData();
		expect(data).toMatchObject({
			toolRef: {
				type: 'node',
				node: { nodeType: SLACK.name, nodeParameters: {} },
			},
		});
		expect(data.existingToolNames).toContain(existing.name);

		const configuredRef: AgentJsonToolRef = {
			type: 'node',
			name: 'Slack (1)',
			node: {
				nodeType: SLACK.name,
				nodeTypeVersion: 1,
				nodeParameters: { resource: 'message' },
				credentials: { slackApi: { id: 'c-2', name: 'Other Slack' } },
			},
		};
		await saveConfiguration(configuredRef);

		expect(onConfirm).toHaveBeenCalledWith({
			tools: [existing, configuredRef],
			mcpServers: [],
		});
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('does not remove a connected node tool when activating its row', async () => {
		const existing = toolRef(SLACK.name);
		const onConfirm = vi.fn();
		render([existing], onConfirm);
		await flushPromises();

		const connected = getItems().find((item) => item.status === 'connected');
		emitConnect(connected!);

		// The connected row now opens config for a new instance; there is no
		// Remove callback on that flow. Removal happens through the capability pills.
		await flushPromises();
		expect(getConfigData().onRemove).toBeUndefined();
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it('appends a configured tool once the configure step saves', async () => {
		const onConfirm = vi.fn();
		render([], onConfirm);
		await flushPromises();

		const slack = getItems().find((item) => item.id === `nodeType:${SLACK.name}`);
		emitConnect(slack!);
		await flushPromises();

		const configuredRef: AgentJsonToolRef = {
			type: 'node',
			name: 'Slack',
			node: {
				nodeType: SLACK.name,
				nodeTypeVersion: 1,
				nodeParameters: { resource: 'message' },
				credentials: { slackApi: { id: 'c-1', name: 'Prod Slack' } },
			},
		};
		await saveConfiguration(configuredRef);

		expect(onConfirm).toHaveBeenCalledWith({
			tools: [configuredRef],
			mcpServers: [],
		});
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('uniquifies the name when the same setup-less tool is added twice', async () => {
		nodeTypesStore.visibleNodeTypesByOutputConnectionTypeNames = {
			[NodeConnectionTypes.AiTool]: [WIKIPEDIA.name],
		};
		const existing: AgentJsonToolRef = {
			type: 'node',
			name: 'Wikipedia',
			node: { nodeType: WIKIPEDIA.name, nodeTypeVersion: 1, nodeParameters: {} },
		};
		const onConfirm = vi.fn();
		render([existing], onConfirm);
		await flushPromises();

		emitConnect(getItems().find((item) => item.id === `nodeType:${WIKIPEDIA.name}`)!);
		await flushPromises();

		expect(getConfigData()).toMatchObject({
			toolRef: { type: 'node', name: 'Wikipedia (1)' },
		});
		await saveConfiguration();

		const [{ tools }] = onConfirm.mock.calls[0];
		expect(tools.map((tool: Extract<AgentJsonToolRef, { type: 'node' }>) => tool.name)).toEqual([
			'Wikipedia',
			'Wikipedia (1)',
		]);
	});

	describe('workflow tools', () => {
		const WORKFLOW = {
			id: 'wf-1',
			name: 'Daily sales digest',
			isArchived: false,
			nodes: [{ type: 'n8n-nodes-base.executeWorkflowTrigger', name: 'When called' }],
		};

		async function renderWithWorkflow(onConfirm = vi.fn()) {
			workflowsListStore.searchWorkflows = vi.fn().mockResolvedValue([WORKFLOW]);
			render([], onConfirm, [], PROJECT_ID, 'workflows');
			await flushPromises();
			return getItems().find((item) => item.id === `workflow:${WORKFLOW.id}`)!;
		}

		it('hides incompatible workflows instead of listing them as disabled items', async () => {
			workflowsListStore.searchWorkflows = vi.fn().mockResolvedValue([
				WORKFLOW,
				{
					id: 'wf-form',
					name: 'Has Form',
					isArchived: false,
					nodes: [
						{ type: 'n8n-nodes-base.executeWorkflowTrigger', name: 'When called' },
						{ type: 'n8n-nodes-base.form', name: 'Form' },
					],
				},
				{
					id: 'wf-no-trigger',
					name: 'No Trigger',
					isArchived: false,
					nodes: [{ type: 'n8n-nodes-base.set', name: 'Set' }],
				},
			]);
			render([], vi.fn(), [], PROJECT_ID, 'workflows');
			await flushPromises();

			const items = getItems();
			// Only the compatible workflow is listed; incompatible ones are
			// filtered out rather than shown as disabled rows (AGENT-1001).
			expect(items.filter((i) => i.kind === 'workflow').map((i) => i.id)).toEqual([
				'workflow:wf-1',
			]);
			// The compatible row carries no "Not published" warning.
			const workflowItem = items.find(
				(i): i is WorkflowConnectionItem => i.kind === 'workflow' && i.id === 'workflow:wf-1',
			);
			expect(workflowItem?.warning).toBeUndefined();
		});

		it('lists callable workflows from other projects and attaches one', async () => {
			const foreign = {
				id: 'wf-foreign',
				name: 'Scheduled Weather Check',
				isArchived: false,
				nodes: [{ type: 'n8n-nodes-base.executeWorkflowTrigger', name: 'When called' }],
				homeProject: { id: 'project-2', name: 'Other project' },
			};
			getCrossProjectCallableWorkflowsMock.mockResolvedValue([foreign]);
			const onConfirm = vi.fn();

			await renderWithWorkflow(onConfirm);

			expect(getCrossProjectCallableWorkflowsMock).toHaveBeenCalledWith(
				expect.anything(),
				PROJECT_ID,
			);
			const items = getItems();
			expect(items.filter((i) => i.kind === 'workflow').map((i) => i.id)).toEqual([
				'workflow:wf-1',
				'workflow:wf-foreign',
			]);

			const foreignItem = items.find((i) => i.id === 'workflow:wf-foreign')!;
			getWorkflowMock.mockResolvedValueOnce(foreign as unknown as IWorkflowDb);
			emitConnect(foreignItem);
			await flushPromises();

			expect(getWorkflowMock).toHaveBeenCalledWith(expect.anything(), 'wf-foreign');
			expect(getConfigData()).toMatchObject({
				toolRef: {
					type: 'workflow',
					workflowId: 'wf-foreign',
					workflow: 'Scheduled Weather Check',
				},
			});
			expect(onConfirm).not.toHaveBeenCalled();
		});

		it('creates a compatible workflow and attaches it after configuration is saved', async () => {
			const existingTool = toolRef(WIKIPEDIA.name);
			const onConfirm = vi.fn();
			// The server picks the next free default name.
			vi.mocked(getNewWorkflowData).mockResolvedValueOnce({ name: 'My workflow 1' });
			workflowsStore.createNewWorkflow.mockResolvedValueOnce({
				...WORKFLOW,
				id: 'new-workflow-id',
				name: 'My workflow 1',
			} as unknown as IWorkflowDb);

			render([existingTool], onConfirm, [], PROJECT_ID, 'workflows');
			await flushPromises();

			emitCreateWorkflow();
			await flushPromises();

			expect(workflowsStore.createNewWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'My workflow 1',
					projectId: PROJECT_ID,
					nodes: expect.arrayContaining([
						expect.objectContaining({
							type: 'n8n-nodes-base.executeWorkflowTrigger',
						}),
					]),
				}),
			);
			expect(onConfirm).not.toHaveBeenCalled();
			expect(uiStore.closeModal).not.toHaveBeenCalled();
			const data = getConfigData();
			expect(data).toMatchObject({
				projectId: PROJECT_ID,
				toolRef: {
					type: 'workflow',
					workflowId: 'new-workflow-id',
					workflow: 'My workflow 1',
					name: 'My workflow 1',
					description: '',
					allOutputs: false,
				},
			});
			if (
				data.kind === 'mcpServer' ||
				data.kind === 'registryMcpServer' ||
				data.toolRef.type !== 'workflow'
			) {
				throw new Error('Expected a workflow tool');
			}

			const configuredRef: AgentJsonToolRef = {
				...data.toolRef,
				description: 'Create the daily sales digest',
			};
			await saveConfiguration(configuredRef);

			expect(onConfirm).toHaveBeenCalledWith({
				tools: [existingTool, configuredRef],
				mcpServers: [],
			});
			expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
			expect(routerResolveMock).toHaveBeenCalledWith({
				name: VIEWS.WORKFLOW,
				params: {
					workflowId: 'new-workflow-id',
					nodeId: SAMPLE_SUBWORKFLOW_TRIGGER_ID,
				},
			});
			expect(windowOpenMock).toHaveBeenCalledWith('/workflow/new-workflow-id', '_blank');
		});

		it('does not attach or open a workflow when creation fails', async () => {
			const error = new Error('network down');
			const onConfirm = vi.fn();
			workflowsStore.createNewWorkflow.mockRejectedValueOnce(error);
			// The tab opens during the click, so a failed create must close it again.
			const tab = { location: { href: '' }, opener: {}, close: vi.fn() };
			windowOpenMock.mockReturnValueOnce(tab as unknown as Window);

			render([], onConfirm, [], PROJECT_ID, 'workflows');
			await flushPromises();
			emitCreateWorkflow();
			await flushPromises();

			expect(onConfirm).not.toHaveBeenCalled();
			expect(windowOpenMock).toHaveBeenCalledTimes(1);
			expect(tab.close).toHaveBeenCalledTimes(1);
			expect(tab.location.href).toBe('');
			expect(showErrorMock).toHaveBeenCalledWith(error, expect.any(String), {
				message: expect.any(String),
			});
		});

		it('refuses a workflow whose body contains an incompatible node', async () => {
			const onConfirm = vi.fn();
			const workflow = await renderWithWorkflow(onConfirm);
			getWorkflowMock.mockResolvedValueOnce({
				...WORKFLOW,
				nodes: [
					{ type: 'n8n-nodes-base.executeWorkflowTrigger', name: 'When called' },
					{ type: 'n8n-nodes-base.form', name: 'Ask the user' },
				],
			} as unknown as IWorkflowDb);

			emitConnect(workflow);
			await flushPromises();

			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
			expect(onConfirm).not.toHaveBeenCalled();
			expect(showErrorMock).toHaveBeenCalledTimes(1);
		});

		it('adds nothing when the compatibility pre-check fetch fails', async () => {
			const onConfirm = vi.fn();
			const workflow = await renderWithWorkflow(onConfirm);
			getWorkflowMock.mockRejectedValueOnce(new Error('network down'));

			emitConnect(workflow);
			await flushPromises();

			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
			expect(onConfirm).not.toHaveBeenCalled();
			expect(showErrorMock).toHaveBeenCalledTimes(1);
		});
	});

	it('does not add a community tool when the install fails', async () => {
		mockCommunityPreviewCatalog();
		installNodeMock.mockResolvedValue({ success: false });

		const onConfirm = vi.fn();
		render([], onConfirm);
		await flushPromises();

		emitConnect(getItems().find((item) => item.id === `nodeType:${COMMUNITY_PREVIEW.name}`)!);
		await flushPromises();

		expect(installNodeMock).toHaveBeenCalledTimes(1);
		expect(onConfirm).not.toHaveBeenCalled();
		expect(uiStore.openModalWithData).not.toHaveBeenCalled();
	});

	it('does not add a community tool when the installed node type cannot be resolved', async () => {
		mockCommunityPreviewCatalog({ installed: false });

		const onConfirm = vi.fn();
		render([], onConfirm);
		await flushPromises();

		emitConnect(getItems().find((item) => item.id === `nodeType:${COMMUNITY_PREVIEW.name}`)!);
		await flushPromises();

		expect(installNodeMock).toHaveBeenCalledTimes(1);
		expect(onConfirm).not.toHaveBeenCalled();
		expect(uiStore.openModalWithData).not.toHaveBeenCalled();
		expect(showErrorMock).toHaveBeenCalledTimes(1);
	});

	describe('MCP servers', () => {
		const SERVER: AgentJsonMcpServerConfig = {
			name: 'github',
			url: 'https://mcp.example.com',
			transport: 'streamableHttp',
			authentication: 'none',
			toolPermissions: {
				categories: { read: 'always_allow', write: 'require_approval' },
			},
		};

		beforeEach(() => {
			nodeTypesStore.getNodeType = vi
				.fn()
				.mockImplementation((name: string) => (name === MCP_TOOL.name ? MCP_TOOL : null));
			nodeTypesStore.visibleNodeTypesByOutputConnectionTypeNames = {
				[NodeConnectionTypes.AiTool]: [MCP_TOOL.name],
			};
		});

		it('puts the MCP Client after existing connections in the Connectors category', async () => {
			render([], vi.fn(), [SERVER]);
			await flushPromises();

			const connectorItems = getItems().filter((item) => item.category === 'mcp');

			expect(connectorItems[0]?.id).toMatch(/^mcp:/);
			expect(connectorItems[1]?.id).toBe(`nodeType:${AI_MCP_TOOL_NODE_TYPE}`);
		});

		it('adds a registry server after credential selection and configuration', async () => {
			const registryServer: McpRegistryServerResponse = {
				slug: 'github',
				nodeTypeName: '@n8n/mcp-registry.github',
				name: 'io.github',
				title: 'GitHub',
				description: 'Manage GitHub repositories',
				tagline: 'GitHub tools',
				version: '1.0.0',
				updatedAt: '2026-09-25T00:00:00.000Z',
				icons: [],
				credentials: [
					{
						credentialType: 'githubMcpOAuth2Api',
						name: 'GitHub OAuth2',
						value: 'oAuth2',
					},
				],
				tools: [{ name: 'list_repositories' }],
				isTemplated: false,
				isOfficial: true,
				status: 'active',
			};
			fetchMcpRegistryCatalogMock.mockResolvedValue([registryServer]);
			const onConfirm = vi.fn();
			render([], onConfirm);
			await flushPromises();

			const item = getItems().find((candidate) => candidate.id === 'registry:github');
			expect(item).toBeDefined();
			expect(item?.title).toBe('GitHub');
			emitSelectCredential(item!, 'githubMcpOAuth2Api', 'credential-1');
			await flushPromises();

			expect(getConfigData()).toMatchObject({
				kind: 'registryMcpServer',
				isNew: true,
				mcpServer: {
					name: 'GitHub',
					authentication: 'githubMcpOAuth2Api',
					credential: 'credential-1',
					metadata: { nodeTypeName: '@n8n/mcp-registry.github' },
					connectionTimeoutMs: 60_000,
				},
			});

			const configured: AgentJsonMcpServerConfig = {
				name: 'GitHub',
				description: registryServer.description,
				url: 'https://mcp.github.test',
				transport: 'streamableHttp',
				authentication: 'githubMcpOAuth2Api',
				credential: 'credential-1',
				metadata: { nodeTypeName: registryServer.nodeTypeName },
				toolPermissions: {
					categories: { read: 'always_allow', write: 'require_approval' },
				},
				connectionTimeoutMs: 60_000,
			};
			await saveConfiguration(configured);

			expect(onConfirm).toHaveBeenCalledWith({ tools: [], mcpServers: [configured] });
		});

		describe('Gateway credits', () => {
			const firecrawl: McpRegistryServerResponse = {
				slug: 'firecrawl',
				nodeTypeName: '@n8n/mcp-registry.firecrawl',
				name: 'dev.firecrawl/mcp',
				title: 'Firecrawl',
				description: 'Scrape the web',
				tagline: 'Firecrawl tools',
				version: '1.0.0',
				updatedAt: '2026-09-25T00:00:00.000Z',
				icons: [],
				credentials: [
					{ credentialType: 'firecrawlMcpOAuth2Api', name: 'OAuth2', value: 'oAuth2' },
					{
						credentialType: 'n8nConnectFirecrawlMcpAiGatewayApi',
						name: 'Gateway credits',
						value: 'aiGateway',
					},
				],
				tools: [{ name: 'firecrawl_scrape' }],
				isTemplated: false,
				isOfficial: true,
				status: 'active',
			};

			it('drafts a Gateway credits entry with the Gateway credits marker', async () => {
				fetchMcpRegistryCatalogMock.mockResolvedValue([firecrawl]);
				render([], vi.fn());
				await flushPromises();

				const item = getItems().find((candidate) => candidate.id === 'registry:firecrawl');
				emitSelectCredential(item!, 'n8nConnectFirecrawlMcpAiGatewayApi', AI_GATEWAY_MANAGED_TAG);
				await flushPromises();

				const { mcpServer } = getConfigData() as { mcpServer: AgentJsonMcpServerConfig };
				expect(mcpServer).toMatchObject({
					authentication: 'none',
					credential: AI_GATEWAY_MANAGED_TAG,
					metadata: { nodeTypeName: firecrawl.nodeTypeName },
				});
			});

			it('shows a saved Gateway credits entry as connected', async () => {
				fetchMcpRegistryCatalogMock.mockResolvedValue([firecrawl]);
				render([], vi.fn(), [
					{
						name: 'Firecrawl',
						url: 'https://mcp.firecrawl.dev/mcp',
						transport: 'streamableHttp',
						authentication: 'none',
						credential: AI_GATEWAY_MANAGED_TAG,
						metadata: { nodeTypeName: firecrawl.nodeTypeName },
					},
				]);
				await flushPromises();

				const connected = getItems().find((item) => item.id.startsWith('mcp:'));
				expect(connected).toMatchObject({ status: 'connected', freeCredits: true });
			});
		});

		it('commits an added MCP server to the host once its configure step saves', async () => {
			const onConfirm = vi.fn();
			render([], onConfirm);
			await flushPromises();

			emitConnect(getItems().find((item) => item.id === `nodeType:${MCP_TOOL.name}`)!);
			await flushPromises();

			expect(onConfirm).not.toHaveBeenCalled();
			expect(getConfigData().kind).toBe('mcpServer');

			await saveConfiguration(SERVER);

			expect(onConfirm).toHaveBeenCalledWith({ tools: [], mcpServers: [SERVER] });
			expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
		});

		it('removes a connected MCP server from its configure step', async () => {
			const onConfirm = vi.fn();
			render([], onConfirm, [SERVER]);
			await flushPromises();

			const connected = getItems().find((item) => item.id.startsWith('mcp:'));
			expect(connected?.title).toBe(SERVER.name);

			emitConnect(connected!);
			await flushPromises();
			expect(getConfigData().onRemove).toBeTypeOf('function');
			await removeConfiguration();

			expect(onConfirm).toHaveBeenCalledWith({ tools: [], mcpServers: [] });
		});
	});

	describe('n8n Connect section', () => {
		beforeEach(() => {
			// Only Slack is gateway-backed; Wikipedia stays a regular own-cred tool.
			settingsStore.isAiGatewayEnabled = true;
			aiGatewayStore.isNodeSupported = vi.fn((name: string) => name === SLACK.name);
			aiGatewayStore.isCredentialTypeSupported = vi.fn((type: string) => type === 'slackApi');
			nodeTypesStore.visibleNodeTypesByOutputConnectionTypeNames = {
				[NodeConnectionTypes.AiTool]: [SLACK.name, WIKIPEDIA.name],
			};
		});

		it('keeps All first and default, with the n8n-connect tab right after it', async () => {
			render();
			await flushPromises();

			// "All" stays the default tab; n8n Connect slots in right after it.
			expect((modalAttrs.categories as string[]).slice(0, 2)).toEqual(['all', 'n8n-connect']);

			const gateway = getItems().find((item) => item.id === `n8n-connect:${SLACK.name}`);
			expect(gateway).toMatchObject({
				category: 'n8n-connect',
				freeCredits: true,
				status: 'none',
			});
			// The own-credential entry stays put so the manual flow is unaffected.
			expect(getItems().find((item) => item.id === `nodeType:${SLACK.name}`)).toBeDefined();
			// A tool the gateway does not back must not leak into the section.
			expect(
				getItems().find((item) => item.id === `n8n-connect:${WIKIPEDIA.name}`),
			).toBeUndefined();
		});

		describe('Gateway credits actions', () => {
			const readWebPage: McpRegistryServerResponse = {
				slug: 'n8n-connect-read-web-page',
				nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
				name: 'com.n8n/gateway-action-read-web-page',
				title: 'Read web page',
				description: 'Read one web page as clean markdown, billed to Gateway credits',
				tagline: 'Read a web page',
				version: '1.0.1',
				updatedAt: '2026-12-01T10:00:00.000Z',
				icons: [],
				credentials: [
					{
						credentialType: 'n8nConnectReadWebPageMcpAiGatewayApi',
						name: 'Gateway credits',
						value: 'aiGateway',
					},
				],
				tools: [{ name: 'read_web_page' }],
				isTemplated: false,
				isOfficial: true,
				status: 'active',
				aiGatewayKind: 'action',
			};

			let adoptionNudgesStore: ReturnType<
				typeof mockedStore<typeof useGatewayCreditsAdoptionNudgesStore>
			>;

			// The catalog lists actions for all users. The modal offers them only to the variant group.
			beforeEach(() => {
				adoptionNudgesStore = mockedStore(useGatewayCreditsAdoptionNudgesStore);
				adoptionNudgesStore.isInExperiment = true;
				adoptionNudgesStore.shouldShowNudges = true;
				adoptionNudgesStore.trackExposure = vi.fn();
			});

			describe('adoption experiment', () => {
				it('lists no action for the control group, but tracks the exposure', async () => {
					adoptionNudgesStore.shouldShowNudges = false;
					fetchMcpRegistryCatalogMock.mockResolvedValue([readWebPage]);
					render();
					await flushPromises();

					expect(getItems().some((item) => item.id === `registry:${readWebPage.slug}`)).toBe(false);
					expect(adoptionNudgesStore.trackExposure).toHaveBeenCalledWith('agent_tools_modal');
				});

				it('tracks the exposure for the variant group', async () => {
					fetchMcpRegistryCatalogMock.mockResolvedValue([readWebPage]);
					render();
					await flushPromises();

					expect(adoptionNudgesStore.trackExposure).toHaveBeenCalledWith('agent_tools_modal');
				});

				it('tracks no exposure outside the experiment', async () => {
					adoptionNudgesStore.isInExperiment = false;
					adoptionNudgesStore.shouldShowNudges = false;
					render();
					await flushPromises();

					expect(adoptionNudgesStore.trackExposure).not.toHaveBeenCalled();
				});

				it('tracks no exposure while Gateway credits are off', async () => {
					settingsStore.isAiGatewayEnabled = false;
					fetchMcpRegistryCatalogMock.mockResolvedValue([readWebPage]);
					render();
					await flushPromises();

					expect(adoptionNudgesStore.trackExposure).not.toHaveBeenCalled();
				});
			});

			it('reports that the user started adding an action', async () => {
				const track = vi.spyOn(useTelemetry(), 'track');
				fetchMcpRegistryCatalogMock.mockResolvedValue([readWebPage]);
				render([], vi.fn());
				await flushPromises();

				const item = getItems().find(({ id }) => id === `registry:${readWebPage.slug}`);
				emitSelectCredential(item!, 'n8nConnectReadWebPageMcpAiGatewayApi', AI_GATEWAY_MANAGED_TAG);
				await flushPromises();

				expect(track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.AGENTS.USER_STARTED_ADDING_AGENT_TOOL,
					expect.objectContaining({ tool_type: 'gateway_action', source: 'manual' }),
				);
			});

			// No own tab: the action sits in the Gateway credits tab, after its nodes.
			it('puts an action in the Gateway credits tab after the nodes, not under Connectors', async () => {
				fetchMcpRegistryCatalogMock.mockResolvedValue([readWebPage]);
				render();
				await flushPromises();

				const items = getItems();
				const action = items.find((item) => item.id === `registry:${readWebPage.slug}`);
				expect(action).toMatchObject({ category: 'n8n-connect', freeCredits: true });
				expect(items.indexOf(action!)).toBeGreaterThan(
					items.findIndex((item) => item.id === `n8n-connect:${SLACK.name}`),
				);
			});

			it('keeps a saved action in the Gateway credits tab', async () => {
				fetchMcpRegistryCatalogMock.mockResolvedValue([readWebPage]);
				render([], vi.fn(), [
					{
						name: 'Read web page',
						url: 'https://gateway.example.com/v1/gateway/mcp/read-web-page',
						transport: 'streamableHttp',
						authentication: 'none',
						credential: AI_GATEWAY_MANAGED_TAG,
						metadata: { nodeTypeName: readWebPage.nodeTypeName },
					},
				]);
				await flushPromises();

				expect(getItems().find((item) => item.id.startsWith('mcp:'))).toMatchObject({
					category: 'n8n-connect',
					status: 'connected',
				});
			});

			// The Gateway credits tab is gone then, so the action stays findable under Connectors.
			it.each([
				{ gateway: false, variant: true },
				{ gateway: true, variant: false },
			])(
				'keeps saved actions under Connectors with gateway=$gateway and variant=$variant',
				async ({ gateway, variant }) => {
					settingsStore.isAiGatewayEnabled = gateway;
					adoptionNudgesStore.shouldShowNudges = variant;
					aiGatewayStore.isNodeSupported = vi.fn().mockReturnValue(false);
					fetchMcpRegistryCatalogMock.mockResolvedValue([readWebPage]);
					render([], vi.fn(), [
						{
							name: 'Read web page',
							url: 'https://gateway.example.com/v1/gateway/mcp/read-web-page',
							transport: 'streamableHttp',
							authentication: 'none',
							credential: AI_GATEWAY_MANAGED_TAG,
							metadata: { nodeTypeName: readWebPage.nodeTypeName },
						},
					]);
					await flushPromises();

					expect(modalAttrs.categories as string[]).not.toContain('n8n-connect');
					expect(getItems().find((item) => item.id.startsWith('mcp:'))).toMatchObject({
						category: 'mcp',
					});
				},
			);

			// The stored action rows stay while Gateway credits are off, so the modal hides them.
			it('lists no action while Gateway credits are off', async () => {
				settingsStore.isAiGatewayEnabled = false;
				fetchMcpRegistryCatalogMock.mockResolvedValue([readWebPage]);
				render();
				await flushPromises();

				expect(getItems().some((item) => item.id === `registry:${readWebPage.slug}`)).toBe(false);
			});

			it('shows the Gateway credits tab for actions when no node is gateway-eligible', async () => {
				aiGatewayStore.isNodeSupported = vi.fn().mockReturnValue(false);
				fetchMcpRegistryCatalogMock.mockResolvedValue([readWebPage]);
				render();
				await flushPromises();

				expect(modalAttrs.categories as string[]).toContain('n8n-connect');
			});
		});

		it('hides the n8n-connect tab when the gateway is disabled', async () => {
			settingsStore.isAiGatewayEnabled = false;
			render();
			await flushPromises();

			expect(modalAttrs.categories as string[]).not.toContain('n8n-connect');
			expect(getItems().some((item) => item.id.startsWith('n8n-connect:'))).toBe(false);
		});

		it('hides the n8n-connect tab when no available tool is gateway-eligible', async () => {
			aiGatewayStore.isNodeSupported = vi.fn().mockReturnValue(false);
			render();
			await flushPromises();

			expect(modalAttrs.categories as string[]).not.toContain('n8n-connect');
		});

		it('opens the configure step with the managed credential pre-selected', async () => {
			const onConfirm = vi.fn();
			render([], onConfirm);
			await flushPromises();

			const gateway = getItems().find((item) => item.id === `n8n-connect:${SLACK.name}`);
			emitConnect(gateway!);
			await flushPromises();

			// Behaves like any other node tool. The configure step opens so the user
			// can pick the operation — only the credential is handled for them.
			expect(onConfirm).not.toHaveBeenCalled();
			expect(uiStore.openModalWithData).not.toHaveBeenCalled();

			const data = getConfigData();
			if (
				data.kind === 'mcpServer' ||
				data.kind === 'registryMcpServer' ||
				data.toolRef.type !== 'node'
			) {
				throw new Error('Expected a node tool');
			}
			expect(data.toolRef.node.credentials).toEqual({
				slackApi: { id: null, name: '', __aiGatewayManaged: true },
			});
		});

		it('commits the gateway tool once its configure step saves', async () => {
			const onConfirm = vi.fn();
			render([], onConfirm);
			await flushPromises();

			const gateway = getItems().find((item) => item.id === `n8n-connect:${SLACK.name}`);
			emitConnect(gateway!);
			await flushPromises();

			await saveConfiguration();

			expect(onConfirm).toHaveBeenCalledTimes(1);
			const [{ tools }] = onConfirm.mock.calls[0];
			expect(tools[0].node.credentials).toEqual({
				slackApi: { id: null, name: '', __aiGatewayManaged: true },
			});
			expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
		});

		it('adds another managed instance with the managed credential preselected', async () => {
			const existing: AgentJsonToolRef = {
				type: 'node',
				name: 'Slack',
				node: {
					nodeType: SLACK.name,
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentials: { slackApi: { id: null, name: '', __aiGatewayManaged: true } },
				},
			};
			const onConfirm = vi.fn();
			render([existing], onConfirm);
			await flushPromises();

			const connected = getItems().find((item) => item.status === 'connected');
			emitConnect(connected!);
			await flushPromises();

			// Activating a connected managed tool routes through the managed add
			// path, so the new instance keeps the __aiGatewayManaged credential.
			const data = getConfigData();
			if (
				data.kind === 'mcpServer' ||
				data.kind === 'registryMcpServer' ||
				data.toolRef.type !== 'node'
			) {
				throw new Error('Expected a node tool');
			}
			expect(data.toolRef.node.credentials).toEqual({
				slackApi: { id: null, name: '', __aiGatewayManaged: true },
			});
			expect(data.existingToolNames).toContain(existing.name);
		});
	});

	describe('restricted node types', () => {
		function restrictedSlackItem() {
			const item = getItems().find((candidate) => candidate.id === `nodeType:${SLACK.name}`);
			if (!item) throw new Error('Missing Slack item');
			return item;
		}

		it('loads the policy for the agent project on mount', async () => {
			const fetchForProject = vi
				.spyOn(useTypeAvailabilityPoliciesStore(), 'fetchForProject')
				.mockResolvedValue(undefined);

			render([], vi.fn(), [], PROJECT_ID);
			await flushPromises();

			expect(fetchForProject).toHaveBeenCalledWith(PROJECT_ID);
		});

		it('refetches the policy on open, so a policy changed since the builder loaded still applies', async () => {
			const reload = vi
				.spyOn(useTypeAvailabilityPoliciesStore(), 'reload')
				.mockResolvedValue(undefined);

			render([], vi.fn(), [], PROJECT_ID);
			await flushPromises();

			expect(reload).toHaveBeenCalled();
		});

		it('flags a restricted tool so the modal can lock it and list it last', async () => {
			mockRestrictedNodeTypes({ [SLACK.name]: 'instance' });

			render();
			await flushPromises();

			expect(restrictedSlackItem()).toMatchObject({
				restriction: { available: false, scope: 'instance' },
			});
			const wikipedia = getItems().find((item) => item.id === `nodeType:${WIKIPEDIA.name}`);
			expect(wikipedia).toBeDefined();
			expect('restriction' in wikipedia! && wikipedia.restriction).toBeFalsy();
		});

		it('adds nothing when a restricted tool is activated', async () => {
			mockRestrictedNodeTypes({ [SLACK.name]: 'instance' });
			const onConfirm = vi.fn();

			render([], onConfirm);
			await flushPromises();

			emitConnect(restrictedSlackItem());
			emitOpenDetail(restrictedSlackItem());
			await flushPromises();

			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
			expect(onConfirm).not.toHaveBeenCalled();
		});

		it('warns and adds nothing when the tool becomes restricted while its configure step is open', async () => {
			mockRestrictedNodeTypes();
			const onConfirm = vi.fn();
			render([], onConfirm);
			await flushPromises();

			const slack = getItems().find((item) => item.id === `nodeType:${SLACK.name}`);
			emitConnect(slack!);
			await flushPromises();

			mockRestrictedNodeTypes({ [SLACK.name]: 'instance' });
			await saveConfiguration(toolRef(SLACK.name));

			expect(onConfirm).not.toHaveBeenCalled();
			expect(showMessageMock).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'warning', message: expect.stringContaining('Slack') }),
			);
			expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
		});

		it('flags a connected tool that a policy now restricts', async () => {
			mockRestrictedNodeTypes({ [SLACK.name]: 'instance' });

			render([toolRef(SLACK.name)]);
			await flushPromises();

			const connected = getItems().find((item) => item.status === 'connected');
			expect(connected).toMatchObject({
				restriction: { available: false, scope: 'instance' },
			});
		});

		it('opens the existing configuration of a connected restricted tool', async () => {
			mockRestrictedNodeTypes({ [SLACK.name]: 'instance' });
			const ref = toolRef(SLACK.name);

			render([ref]);
			await flushPromises();

			const connected = getItems().find((item) => item.status === 'connected');
			emitOpenDetail(connected!);
			await flushPromises();

			const data = getConfigData();
			expect(
				data.kind !== 'mcpServer' && data.kind !== 'registryMcpServer' && data.toolRef,
			).toEqual(ref);
			expect(data.onRemove).toBeDefined();
		});

		it('does not keep Save and the title locked after leaving a restricted tool', async () => {
			mockRestrictedNodeTypes({ [SLACK.name]: 'instance' });
			restrictedFormNodeTypes.add(SLACK.name);

			render([toolRef(SLACK.name)]);
			await flushPromises();

			const connected = getItems().find((item) => item.status === 'connected');
			emitOpenDetail(connected!);
			await flushPromises();

			const saveButton = () => document.querySelector('[data-testid="agent-tool-config-save"]');
			expect(saveButton()).toBeDisabled();
			expect(multiStepAttrs['editable-title']).toBe(false);

			const back = document.querySelector('[data-test-id="agent-modal-back"]');
			if (!(back instanceof HTMLButtonElement)) throw new Error('Missing Back button');
			back.click();
			await flushPromises();

			// This form never reports a restriction, as with registry MCP servers.
			const wikipedia = getItems().find((item) => item.id === `nodeType:${WIKIPEDIA.name}`);
			emitConnect(wikipedia!);
			await flushPromises();

			expect(saveButton()).not.toBeDisabled();
			expect(multiStepAttrs['editable-title']).toBe(true);
		});

		it('adds nothing when the install reports the selected tool as restricted', async () => {
			mockCommunityPreviewCatalog();
			mockRestrictedNodeTypes();
			installNodeMock.mockResolvedValue({ success: true, restricted: true });
			render();
			await flushPromises();

			const preview = getItems().find((item) => item.id === `nodeType:${COMMUNITY_PREVIEW.name}`);
			emitConnect(preview!);
			await flushPromises();

			expect(installNodeMock).toHaveBeenCalledWith(
				expect.objectContaining({ selectedNodeType: COMMUNITY_PREVIEW.name }),
			);
			expect(configFormData).toBeNull();
			// The install toast names the restricted tool, so no second warning appears.
			expect(showMessageMock).not.toHaveBeenCalled();
		});

		it('leaves the list untouched when nothing is restricted', async () => {
			mockRestrictedNodeTypes();

			render();
			await flushPromises();

			const nodeItems = getItems().filter((item) => item.id.startsWith('nodeType:'));
			expect(nodeItems.map((item) => item.id)).toEqual([
				`nodeType:${SLACK.name}`,
				`nodeType:${WIKIPEDIA.name}`,
			]);
			expect(nodeItems.every((item) => !('restriction' in item && item.restriction))).toBe(true);
		});
	});

	describe('tool guardrails wiring', () => {
		it('hands the wiring to the configure step of a connected tool', async () => {
			// A connected node row activates "add another instance"; a restricted
			// one opens the existing configuration, which is the path the
			// guardrails section rides on.
			mockRestrictedNodeTypes({ [SLACK.name]: 'instance' });
			const guardrails: ToolGuardrailsWiring = {
				getGuardrails: () => [],
				getTools: () => [],
				onUpdateGuardrails: vi.fn(),
			};

			render([toolRef(SLACK.name)], vi.fn(), [], PROJECT_ID, 'tools', guardrails);
			await flushPromises();

			const connected = getItems().find((item) => item.status === 'connected');
			emitOpenDetail(connected!);
			await flushPromises();

			const data = getConfigData();
			const handed =
				data.kind !== 'mcpServer' && data.kind !== 'registryMcpServer'
					? data.guardrails
					: undefined;
			expect(handed).toBeDefined();
			// Props arrive behind a reactive proxy, so compare the wiring's own
			// functions rather than the wrapper object identity.
			expect(handed?.getGuardrails).toBe(guardrails.getGuardrails);
			expect(handed?.getTools).toBe(guardrails.getTools);
			expect(handed?.onUpdateGuardrails).toBe(guardrails.onUpdateGuardrails);
		});

		it('adds no wiring to the configure step of a tool being added', async () => {
			const guardrails: ToolGuardrailsWiring = {
				getGuardrails: () => [],
				getTools: () => [],
				onUpdateGuardrails: vi.fn(),
			};

			render([], vi.fn(), [], PROJECT_ID, 'tools', guardrails);
			await flushPromises();

			const wikipedia = getItems().find((item) => item.id === `nodeType:${WIKIPEDIA.name}`);
			emitOpenDetail(wikipedia!);
			await flushPromises();

			const data = getConfigData();
			expect(
				data.kind !== 'mcpServer' && data.kind !== 'registryMcpServer'
					? data.guardrails
					: 'unexpected mcp data',
			).toBeUndefined();
		});

		it('adds no wiring when the host passes none', async () => {
			mockRestrictedNodeTypes({ [SLACK.name]: 'instance' });
			render([toolRef(SLACK.name)]);
			await flushPromises();

			const connected = getItems().find((item) => item.status === 'connected');
			emitOpenDetail(connected!);
			await flushPromises();

			const data = getConfigData();
			expect(
				data.kind !== 'mcpServer' && data.kind !== 'registryMcpServer'
					? data.guardrails
					: 'unexpected mcp data',
			).toBeUndefined();
		});

		it('closes itself and hands over to the guardrail modal, stashing the tool to resume', async () => {
			// A connected node row activates "add another instance"; a restricted
			// one opens the existing configuration, which the guardrails flow rides on.
			mockRestrictedNodeTypes({ [SLACK.name]: 'instance' });
			const guardrails: ToolGuardrailsWiring = {
				getGuardrails: () => [],
				getTools: () => [],
				onUpdateGuardrails: vi.fn(),
			};
			const ref = toolRef(SLACK.name);

			render([ref], vi.fn(), [], PROJECT_ID, 'tools', guardrails);
			await flushPromises();

			const connected = getItems().find((item) => item.status === 'connected');
			emitOpenDetail(connected!);
			await flushPromises();

			const openGuardrail = document.querySelector('[data-test-id="stub-open-guardrail"]');
			if (!(openGuardrail instanceof HTMLElement)) throw new Error('Missing stub emit button');
			openGuardrail.click();
			await flushPromises();

			// The wrapper closes and stashes the tool being configured.
			expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
			const stashed = uiStore.modalStateById[MODAL_NAME].data as {
				resumeToolRef?: AgentJsonToolRef;
			};
			expect(stashed.resumeToolRef).toEqual(ref);
			// The guardrail modal receives the request and the wiring.
			expect(uiStore.openModalWithData).toHaveBeenCalledWith(
				expect.objectContaining({
					name: AGENT_GUARDRAIL_MODAL_KEY,
					data: expect.objectContaining({
						guardrail: null,
						kind: 'keywords',
						onUpdateGuardrails: guardrails.onUpdateGuardrails,
					}),
				}),
			);
			const call = vi.mocked(uiStore.openModalWithData).mock.calls.at(-1)?.[0] as unknown as {
				data: { onExit: () => void };
			};
			expect(typeof call.data.onExit).toBe('function');

			// The exit callback reopens the wrapper.
			const openModalSpy = vi.spyOn(uiStore, 'openModal');
			call.data.onExit();
			expect(openModalSpy).toHaveBeenCalledWith(MODAL_NAME);
		});

		it('reopens on the Guardrails tab of the stashed tool after a guardrail edit', async () => {
			const guardrails: ToolGuardrailsWiring = {
				getGuardrails: () => [],
				getTools: () => [],
				onUpdateGuardrails: vi.fn(),
			};
			const ref = toolRef(SLACK.name);

			render([ref], vi.fn(), [], PROJECT_ID, 'tools', guardrails, ref);
			await flushPromises();

			// The resume lands directly on the tool's config step, not the picker.
			const data = getConfigData();
			expect(data).toMatchObject({ toolRef: ref, initialTab: 'guardrails' });
			// The stash is consumed, so a later manual open starts at the picker.
			const stored = uiStore.modalStateById[MODAL_NAME].data as {
				resumeToolRef?: AgentJsonToolRef;
			};
			expect(stored.resumeToolRef).toBeUndefined();
		});
	});
});
