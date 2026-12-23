<script setup lang="ts">
import {
	computed,
	effectScope,
	onBeforeUnmount,
	onMounted,
	provide,
	ref,
	shallowRef,
	watch,
} from 'vue';
import { v4 as uuidv4 } from 'uuid';
import isEqual from 'lodash/isEqual';
import { useI18n } from '@n8n/i18n';
import { N8nButton, N8nIcon } from '@n8n/design-system';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	INCOMPATIBLE_WORKFLOW_TOOL_BODY_NODE_TYPES,
	type McpRegistryServerResponse,
} from '@n8n/api-types';
import {
	NodeConnectionTypes,
	isCommunityPackageName,
	resolveSupportedCredentialActivation,
} from 'n8n-workflow';
import type { INode, INodeTypeDescription } from 'n8n-workflow';

import { getWorkflow } from '@/app/api/workflows';
import { AI_MCP_TOOL_NODE_TYPE } from '@/app/constants/nodeTypes';
import { useToast } from '@n8n/composables/useToast';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useNodeTypesLoad } from '@/app/composables/useNodeTypesLoad';
import { useUIStore } from '@/app/stores/ui.store';
import { stripToolSuffix, useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import { useInstallNode } from '@/features/settings/communityNodes/composables/useInstallNode';
import { useUsersStore } from '@n8n/stores/users.store';
import {
	listenForCredentialChanges,
	useCredentialsStore,
} from '@/features/credentials/credentials.store';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';
import {
	filterAndSearchNodes,
	getNodeItemRestriction,
	isAiGatewayEligibleNode,
	isNodePreviewKey,
	removePreviewToken,
} from '@/features/shared/nodeCreator/nodeCreator.utils';
import { useRestrictedNodeWarning } from '@/features/shared/nodeCreator/composables/useRestrictedNodeWarning';
import {
	useTypeAvailability,
	useTypeAvailabilityPoliciesStore,
} from '@n8n/frontend-module-type-availability-policies';
import type { IWorkflowDb } from '@/Interface';
import { WORKFLOW_PUBLISH_HELP_ACCEPTED_KEY } from '@/features/agents/agents.eventBus';
import ToolsConnectionModal from '@/features/shared/toolsConnection/ToolsConnectionModal.vue';
import McpRegistrySuggestionFooter from '@/app/components/McpRegistrySuggestionFooter.vue';
import { iconForMcpRegistryServer } from '@/features/shared/toolsConnection/mcpRegistryIcon';
import {
	hasToolConnection,
	TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY,
	TOOL_CONNECTION_CREDITS_LABEL_KEY,
	type McpServerConnectionItem,
	type McpServerTool,
	type NodeConnectionItem,
	type ToolCategoryKey,
	type ToolConnectionItem,
	type ToolCredentialRef,
	type WorkflowConnectionItem,
} from '@/features/shared/toolsConnection/types';

import {
	getExistingToolNames,
	nodeTypeToNewToolRef,
	toolRefToNode,
	workflowToNewToolRef,
} from '../composables/useAgentToolRefAdapter';
import {
	hasInputs,
	mergeWorkflowsById,
	toolCategoryForNodeType,
	useAgentToolCatalog,
} from '../composables/useAgentToolCatalog';
import { useAgentToolTelemetry } from '../composables/useAgentToolTelemetry';
import {
	defaultAgentMcpToolPermissions,
	isMcpRelatedNodeType,
	isMcpRegistryNodeType,
	mcpServerToNode,
	nodeTypeToNewMcpServer,
} from '../composables/useMcpServerAdapter';
import type { AgentJsonMcpServerConfig, AgentJsonToolRef, WorkflowToolRef } from '../types';
import { AGENT_GUARDRAIL_MODAL_KEY } from '../constants';
import type { OpenGuardrailRequest, ToolGuardrailsWiring } from './AgentToolGuardrailsSection.vue';
import {
	isAiGatewayMcpEntry,
	toMcpEntryAuth,
	toMcpRegistryCredentialRefs,
} from '../utils/mcpRegistryCredentialRefs';
import { useAgentMcpDiscovery } from '../composables/useAgentMcpDiscovery';
import { useCanCreateAgentWorkflow } from '../composables/useCanCreateAgentWorkflow';
import { useCreateAgentSampleWorkflow } from '../composables/useCreateAgentSampleWorkflow';
import {
	DEFAULT_AGENT_MCP_CONNECTION_TIMEOUT_MS,
	type AgentRegistryMcpDraft,
} from '../composables/useAgentRegistryMcpConfig';
import type { ToolPickerMode } from './AgentCapabilitiesSection.types';
import { toToolIconSource } from '../utils/toolIconSource';
import AgentToolConfigContent, { type AgentToolConfigData } from './AgentToolConfigContent.vue';
import type { ToolConfigTab } from './AgentToolConfigForm.vue';
import AgentToolConfigCredentialPicker from './AgentToolConfigCredentialPicker.vue';
import AgentToolConfigTitleIcon from './AgentToolConfigTitleIcon.vue';
import AgentModalMultiStep from './modals/AgentModalMultiStep.vue';

const BASE_CATEGORIES: ToolCategoryKey[] = ['all', 'mcp', 'app-action', 'workflows'];
/** Prefix for the synthetic ids of gateway-backed rows in the n8n Connect section. */
const N8N_CONNECT_ID_PREFIX = 'n8n-connect:';
const incompatibleWorkflowToolBodyNodeTypes = new Set<string>(
	INCOMPATIBLE_WORKFLOW_TOOL_BODY_NODE_TYPES,
);

// DynamicModalLoader passes `open`/`active`/`mode`/`activeId` alongside the
// props we declare. Without this they fall through onto ToolsConnectionModal,
// and the inherited `open` (always true while mounted) wins over our own
// binding via mergeProps — pinning the dialog open.
defineOptions({ inheritAttrs: false });

import type { AgentHitlContext } from './agent-hitl.types';

const props = defineProps<{
	modalName: string;
	data: {
		mode: ToolPickerMode;
		tools: AgentJsonToolRef[];
		mcpServers?: AgentJsonMcpServerConfig[];
		projectId: string;
		agentId?: string;
		supportsToolApproval?: boolean;
		approvalContext?: AgentHitlContext;
		/** Agent-level guardrails wiring, threaded into the config step for existing tools. */
		guardrails?: ToolGuardrailsWiring;
		/**
		 * Set while a guardrail edit replaces this modal: on reopen, the picker
		 * jumps back to the config step of this tool instead of the list.
		 */
		resumeToolRef?: AgentJsonToolRef;
		resumeToolDraft?: AgentJsonToolRef;
		takeWorkflowToolDraft?: () =>
			| { original?: WorkflowToolRef; draft: WorkflowToolRef }
			| undefined;
		onWorkflowPublishHelpAccepted?: (draft: WorkflowToolRef, original?: WorkflowToolRef) => void;
		onConfirm: (payload: {
			tools?: AgentJsonToolRef[];
			mcpServers?: AgentJsonMcpServerConfig[];
			renamedTool?: { from: string; to: string };
		}) => void;
	};
}>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();
const uiStore = useUIStore();
const rootStore = useRootStore();
const settingsStore = useSettingsStore();
const aiGatewayStore = useAiGatewayStore();
const adoptionNudgesStore = useGatewayCreditsAdoptionNudgesStore();
// The shared modal/rows read the credits pill copy through injection so they
// stay free of editor-ui stores (see toolsConnection/types.ts).
provide(
	TOOL_CONNECTION_CREDITS_LABEL_KEY,
	computed(() => aiGatewayStore.creditsLabelKey),
);
const toast = useToast();
const credentialsStore = useCredentialsStore();
const typeAvailabilityPoliciesStore = useTypeAvailabilityPoliciesStore();
useTypeAvailability(() => props.data.projectId);
const toolTelemetry = useAgentToolTelemetry(props.data.agentId);
const { createCredentialAdapter, fetchCatalog, preloadCredentials } = useAgentMcpDiscovery(
	() => props.data.projectId,
);
const {
	availableToolTypes,
	availableWorkflows,
	availableCrossProjectWorkflows,
	loadWorkflows,
	resolveToolNodeType,
} = useAgentToolCatalog();
const { installNode: installCommunityNode } = useInstallNode();
const { warnIfRestricted } = useRestrictedNodeWarning();
const usersStore = useUsersStore();

const searchQuery = ref('');
const installingToolName = ref<string | null>(null);
const isWorkflow = computed(() => props.data.mode === 'workflows');
const { isCreating: isCreatingWorkflow, createAndOpenWorkflow } = useCreateAgentSampleWorkflow();
const canCreateWorkflow = useCanCreateAgentWorkflow(() => props.data.projectId);

interface WorkingToolEntry {
	localId: string;
	ref: AgentJsonToolRef;
}

interface WorkingMcpServerEntry {
	localId: string;
	server: AgentJsonMcpServerConfig;
}

function toWorkingToolEntries(
	tools: AgentJsonToolRef[],
	existingEntries: WorkingToolEntry[] = [],
): WorkingToolEntry[] {
	return tools.map((ref, index) => ({
		localId: existingEntries[index]?.localId ?? uuidv4(),
		ref,
	}));
}

function toWorkingMcpServerEntries(
	servers: AgentJsonMcpServerConfig[],
	existingEntries: WorkingMcpServerEntry[] = [],
): WorkingMcpServerEntry[] {
	return servers.map((server, index) => ({
		localId: existingEntries[index]?.localId ?? uuidv4(),
		server,
	}));
}

const workingToolEntries = ref<WorkingToolEntry[]>(toWorkingToolEntries(props.data.tools));
watch(
	() => props.data.tools,
	(tools) => {
		workingToolEntries.value = toWorkingToolEntries(tools, workingToolEntries.value);
	},
);

const workingMcpServerEntries = ref<WorkingMcpServerEntry[]>(
	toWorkingMcpServerEntries(props.data.mcpServers ?? []),
);
watch(
	() => props.data.mcpServers ?? [],
	(servers) => {
		workingMcpServerEntries.value = toWorkingMcpServerEntries(
			servers,
			workingMcpServerEntries.value,
		);
	},
);

const workingTools = computed(() => workingToolEntries.value.map(({ ref }) => ref));
const workingMcpServers = computed(() => workingMcpServerEntries.value.map(({ server }) => server));
const configData = shallowRef<AgentToolConfigData | null>(null);
const configContent = ref<InstanceType<typeof AgentToolConfigContent> | null>(null);
const configTitle = ref('');
const configSession = ref(0);
const mcpCatalog = ref<McpRegistryServerResponse[]>([]);
/** The modal offers Gateway credits actions only in the variant group of the adoption experiment. */
const showGatewayActions = computed(
	() => settingsStore.isAiGatewayEnabled && adoptionNudgesStore.shouldShowNudges,
);
const credentialPicker = ref<InstanceType<typeof AgentToolConfigCredentialPicker> | null>(null);
const configIsRestricted = ref(false);
/** The tool whose config step is open, for the guardrail handover's resume. */
let activeConfigEntry: WorkingToolEntry | null = null;

const isCredentialModalOpen = computed(
	() => uiStore.modalsById[CREDENTIAL_EDIT_MODAL_KEY]?.open === true,
);

const isOpen = computed({
	get: () => uiStore.modalsById[props.modalName]?.open === true,
	set: (value: boolean) => {
		if (!value) closeModal();
	},
});

provide(WORKFLOW_PUBLISH_HELP_ACCEPTED_KEY, () => {
	if (!isOpen.value) return;
	const draft = configContent.value?.getToolDraft();
	if (draft?.type !== 'workflow') return;
	const original = activeConfigEntry?.ref;
	props.data.onWorkflowPublishHelpAccepted?.(
		draft,
		original?.type === 'workflow' ? original : undefined,
	);
});

const currentStep = computed(() => (configData.value ? 'configure' : 'select'));
const pickerTitle = computed(() =>
	isWorkflow.value ? i18n.baseText('workflows.add') : i18n.baseText('agents.builder.tools.add'),
);
const modalTitle = computed(() => (configData.value ? configTitle.value : pickerTitle.value));
const configIsCustom = computed(
	() =>
		configData.value?.kind !== 'mcpServer' &&
		configData.value?.kind !== 'registryMcpServer' &&
		configData.value?.toolRef.type === 'custom',
);
const saveDisabled = computed(
	() =>
		isCredentialModalOpen.value ||
		configIsRestricted.value ||
		(configData.value?.kind === 'registryMcpServer' && (configContent.value?.saveDisabled ?? true)),
);

function initialConfigTitle(data: AgentToolConfigData): string {
	if (data.kind === 'mcpServer' || data.kind === 'registryMcpServer') return data.mcpServer.name;
	if (data.toolRef.type === 'custom') {
		return data.customTool?.descriptor.name ?? data.toolRef.id;
	}
	return data.toolRef.name ?? '';
}

function openConfigModal(data: AgentToolConfigData) {
	// Only some forms report a restriction, so clear the previous tool's state.
	configIsRestricted.value = false;
	configData.value = data;
	configTitle.value = initialConfigTitle(data);
	configSession.value += 1;
}

function closeModal() {
	uiStore.closeModal(props.modalName);
	configData.value = null;
	activeConfigEntry = null;
	configIsRestricted.value = false;
}

function backToPicker() {
	configData.value = null;
	activeConfigEntry = null;
	configIsRestricted.value = false;
	configTitle.value = '';
}

/**
 * A guardrail edit replaces this modal: stash which tool was being configured,
 * close (the data stays in the store), and hand over to the guardrail modal.
 * Its exit callback reopens this modal; the stashed ref lands it back on the
 * config step instead of the picker.
 */
function handleOpenGuardrail(request: OpenGuardrailRequest) {
	const data = configData.value;
	const wiring =
		data && data.kind !== 'mcpServer' && data.kind !== 'registryMcpServer'
			? data.guardrails
			: undefined;
	const entry = activeConfigEntry;
	if (!wiring || !entry) return;
	uiStore.setModalData({
		name: props.modalName,
		data: {
			...props.data,
			resumeToolRef: entry.ref,
			resumeToolDraft: configContent.value?.getToolDraft(),
		},
	});
	closeModal();
	uiStore.openModalWithData({
		name: AGENT_GUARDRAIL_MODAL_KEY,
		data: {
			guardrail: request.guardrail,
			...(request.kind ? { kind: request.kind } : {}),
			getGuardrails: wiring.getGuardrails,
			getModelGuardrails: wiring.getModelGuardrails,
			getTools: wiring.getTools,
			getApprovalConfigurations: wiring.getApprovalConfigurations,
			getApprovalContext: wiring.getApprovalContext,
			getProjectId: wiring.getProjectId,
			getAgentId: wiring.getAgentId,
			disabled: wiring.disabled,
			onUpdateGuardrails: wiring.onUpdateGuardrails,
			onUpdateAllGuardrails: wiring.onUpdateAllGuardrails,
			onExit: () => uiStore.openModal(props.modalName),
		},
	});
}

/** Reopen the configuration step after a handoff. */
function resumeToolConfigStep() {
	const workflowDraft = props.data.takeWorkflowToolDraft?.();
	if (workflowDraft) {
		const { original, draft } = workflowDraft;
		if (!original) {
			openConfigForNewRef(draft);
		} else {
			const entry = workingToolEntries.value.find(({ ref }) => isEqual(ref, original));
			if (entry) openConfigForToolEntry(entry, 'params', draft);
		}
		return;
	}
	const { resumeToolRef, resumeToolDraft } = props.data;
	if (!resumeToolRef) return;
	// Consume once, so a later manual open starts at the picker.
	uiStore.setModalData({
		name: props.modalName,
		data: { ...props.data, resumeToolRef: undefined, resumeToolDraft: undefined },
	});
	const entry = workingToolEntries.value.find((candidate) => candidate.ref === resumeToolRef);
	if (entry) openConfigForToolEntry(entry, 'guardrails', resumeToolDraft);
}

function updateConfigTitle(value: string) {
	configTitle.value = value;
	configContent.value?.changeTitle(value);
}

function saveConfig() {
	if (configContent.value?.confirm()) closeModal();
}

async function removeConfig() {
	if (await configContent.value?.remove()) closeModal();
}

function handleInteractOutside(event: Event) {
	if (isCredentialModalOpen.value) event.preventDefault();
}

const isLoadingCredentials = ref(false);
// The tool list shows the built-in tools from the node types.
const { isLoading: nodeTypesLoading } = useNodeTypesLoad();

/**
 * Block until the project's credentials are in the store, so rows do not show as
 * unconnected. A slice already fetched for this project refreshes in the background.
 */
async function loadCredentials() {
	isLoadingCredentials.value = !credentialsStore.hasUsableCredentialsForScope({
		projectId: props.data.projectId,
	});
	try {
		await preloadCredentials();
	} catch (error) {
		console.error('Failed to fetch credentials', error);
	} finally {
		isLoadingCredentials.value = false;
	}
}

onMounted(() => {
	if (isWorkflow.value) void loadWorkflows(props.data.projectId, true);
	if (!isWorkflow.value) {
		void loadRegistryCatalog();
		void loadCredentials();
	}
	// The builder loads the policy once and keeps it, so a policy that changed since then would
	// still offer a blocked type here and the save would be refused. Refetch on open: this is the
	// one place where the verdicts decide what the user may pick.
	void typeAvailabilityPoliciesStore.reload();
	// Same catalog load the canvas uses for verified community previews.
	void nodeTypesStore.fetchCommunityNodePreviews();
	// Config gates which tools are eligible for the n8n Connect section; the
	// wallet drives the credits pill copy (Free credits vs n8n credits). Fetch
	// both here so the section is correct without relying on a sibling (sidebar
	// or model selector) having loaded them first.
	if (settingsStore.isAiGatewayEnabled) {
		void aiGatewayStore.fetchConfig();
		void aiGatewayStore.fetchWallet();
	}
	// A guardrail edit reopens this modal through the stashed ref: land back on
	// the tool's config step instead of the picker.
	resumeToolConfigStep();
});

const credentialListeners = effectScope(true);
credentialListeners.run(() => {
	listenForCredentialChanges({
		store: credentialsStore,
		onCredentialDeleted: handleCredentialDeleted,
	});
});
onBeforeUnmount(() => credentialListeners.stop());

function makeUniqueName(
	baseName: string,
	existingNames: string[],
	format?: (name: string, counter: number) => string,
): string {
	const defaultFormat = (name: string, counter: number) => `${name} (${counter})`;
	const formatFn = format ?? defaultFormat;
	if (!existingNames.includes(baseName)) return baseName;
	let counter = 1;
	while (existingNames.includes(formatFn(baseName, counter))) {
		counter++;
	}
	return formatFn(baseName, counter);
}

function resolveMcpNodeType(server: AgentJsonMcpServerConfig): INodeTypeDescription | null {
	const preferredTypeName = server.metadata?.nodeTypeName ?? AI_MCP_TOOL_NODE_TYPE;
	return (
		nodeTypesStore.getNodeType(preferredTypeName) ??
		nodeTypesStore.getNodeType(AI_MCP_TOOL_NODE_TYPE)
	);
}

function getExistingMcpServerNames(
	servers: AgentJsonMcpServerConfig[],
	exclude?: AgentJsonMcpServerConfig,
): string[] {
	return servers.filter((server) => server !== exclude).map((server) => server.name);
}

function commit(renamedTool?: { from: string; to: string }) {
	props.data.onConfirm({
		tools: workingTools.value,
		mcpServers: workingMcpServers.value,
		...(renamedTool ? { renamedTool } : {}),
	});
}

function addToolRef(savedRef: AgentJsonToolRef) {
	// The policy can finish loading while the config form is open.
	if (savedRef.type === 'node' && warnIfRestricted(savedRef.node.nodeType)) return;

	workingToolEntries.value = [...workingToolEntries.value, { localId: uuidv4(), ref: savedRef }];
	commit();
}

function addMcpServer(savedServer: AgentJsonMcpServerConfig) {
	workingMcpServerEntries.value = [
		...workingMcpServerEntries.value,
		{ localId: uuidv4(), server: savedServer },
	];
	commit();
}

function openConfigForNewRef(newRef: AgentJsonToolRef) {
	openConfigModal({
		toolRef: newRef,
		projectId: props.data.projectId,
		agentId: props.data.agentId,
		supportsToolApproval: props.data.supportsToolApproval,
		approvalContext: props.data.approvalContext,
		existingToolNames: getExistingToolNames(workingTools.value),
		onConfirm: (savedRef: AgentJsonToolRef) => {
			addToolRef(savedRef);
		},
	});
}

function openConfigForNewMcpServer(
	server: AgentJsonMcpServerConfig,
	nodeType: INodeTypeDescription,
) {
	openConfigModal({
		kind: 'mcpServer',
		mcpServer: server,
		initialNode: mcpServerToNode(server, nodeType),
		projectId: props.data.projectId,
		agentId: props.data.agentId,
		supportsToolApproval: props.data.supportsToolApproval,
		approvalContext: props.data.approvalContext,
		existingToolNames: getExistingMcpServerNames(workingMcpServers.value),
		onConfirm: (savedServer: AgentJsonMcpServerConfig) => {
			addMcpServer(savedServer);
		},
	});
}

function handleAddMcpServer(nodeType: INodeTypeDescription) {
	const newServer = nodeTypeToNewMcpServer(nodeType, props.data.supportsToolApproval !== false);
	newServer.name = makeUniqueName(
		newServer.name,
		getExistingMcpServerNames(workingMcpServers.value),
		(name, counter) => `${name}-${counter}`,
	);
	openConfigForNewMcpServer(newServer, nodeType);
}

function isCommunityPreviewTool(nodeType: INodeTypeDescription): boolean {
	if (!isNodePreviewKey(nodeType.name)) return false;
	return !!nodeTypesStore.communityNodeType(stripToolSuffix(nodeType.name));
}

/** Reviewed and approved by n8n, whether or not it is installed yet. */
function isVerifiedCommunityTool(nodeType: INodeTypeDescription): boolean {
	return (
		isCommunityPackageName(nodeType.name) &&
		!!nodeTypesStore.communityNodeType(stripToolSuffix(nodeType.name))?.isOfficialNode
	);
}

function communityPackageNameFor(nodeType: INodeTypeDescription): string {
	const baseName = stripToolSuffix(nodeType.name);
	return (
		nodeTypesStore.communityNodeType(baseName)?.packageName ??
		removePreviewToken(nodeType.name.split('.')[0] ?? nodeType.name)
	);
}

async function installAndAddCommunityPreview(nodeType: INodeTypeDescription) {
	installingToolName.value = nodeType.name;
	try {
		const result = await installCommunityNode({
			type: 'verified',
			packageName: communityPackageNameFor(nodeType),
			nodeType: stripToolSuffix(nodeType.name),
			selectedNodeType: nodeType.name,
			telemetry: { source: 'agent builder tools', hasQuickConnect: false },
		});
		if (!result.success) return;

		const installedName = removePreviewToken(nodeType.name);
		const installed = nodeTypesStore.getNodeType(installedName);
		if (!installed) {
			toast.showError(
				new Error(i18n.baseText('agents.tools.install.unresolved.message')),
				i18n.baseText('agents.tools.install.unresolved.title'),
			);
			return;
		}
		if (result.restricted) return;
		addNodeTool(installed);
	} finally {
		installingToolName.value = null;
	}
}

async function handleAddTool(nodeType: INodeTypeDescription) {
	if (getNodeItemRestriction(nodeType.name)) return;

	if (isMcpRelatedNodeType(nodeType.name) && !isMcpRegistryNodeType(nodeType.name)) {
		handleAddMcpServer(nodeType);
		return;
	}
	if (isMcpRegistryNodeType(nodeType.name)) return;

	if (isCommunityPreviewTool(nodeType)) {
		await installAndAddCommunityPreview(nodeType);
		return;
	}

	addNodeTool(nodeType);
}

function addNodeTool(nodeType: INodeTypeDescription) {
	toolTelemetry.trackAddStarted('node');
	const newRef = nodeTypeToNewToolRef(nodeType);
	if (newRef.type === 'node') {
		openConfigForNewRef({
			...newRef,
			name: makeUniqueName(
				newRef.name ?? nodeType.displayName,
				getExistingToolNames(workingTools.value),
			),
		});
	} else {
		openConfigForNewRef({
			...newRef,
		});
	}
}

/**
 * Add a gateway-backed tool. Same flow as any other node tool — the config
 * modal opens so the user can pick the operation — the only difference being
 * the n8n Connect managed credential is pre-selected, so no credential setup.
 */
function addManagedNodeTool(nodeType: INodeTypeDescription) {
	if (getNodeItemRestriction(nodeType.name)) return;

	toolTelemetry.trackAddStarted('node');
	const newRef = nodeTypeToNewToolRef(nodeType);

	const activation = resolveSupportedCredentialActivation(
		nodeType,
		{ typeVersion: newRef.node.nodeTypeVersion, parameters: {} },
		aiGatewayStore.isCredentialTypeSupported,
	);
	if (activation) {
		newRef.node.nodeParameters = activation.parameters;
		newRef.node.credentials = {
			[activation.credentialType]: { id: null, name: '', __aiGatewayManaged: true },
		};
	}

	openConfigForNewRef(newRef);
}

async function handleAddWorkflow(workflow: IWorkflowDb) {
	toolTelemetry.trackAddStarted('workflow');

	let full: IWorkflowDb;
	try {
		full = await getWorkflow(rootStore.restApiContext, workflow.id);
	} catch (error) {
		toast.showError(error, i18n.baseText('agents.tools.workflow.fetchFailed.title'), {
			message: i18n.baseText('agents.tools.workflow.fetchFailed.message'),
		});
		return;
	}

	const incompatible = (full.nodes ?? []).filter((node) =>
		incompatibleWorkflowToolBodyNodeTypes.has(node.type),
	);
	if (incompatible.length > 0) {
		const nodeNames = incompatible.map((n) => n.name).join(', ');
		toast.showError(
			new Error(
				i18n.baseText('agents.tools.workflow.incompatible.message', {
					interpolate: { name: workflow.name, nodes: nodeNames },
				}),
			),
			i18n.baseText('agents.tools.workflow.incompatible.title'),
		);
		return;
	}

	openConfigForNewRef(workflowToNewToolRef(workflow));
}

async function handleCreateWorkflow() {
	const projectId = props.data.projectId;
	if (!projectId || !canCreateWorkflow.value || isCreatingWorkflow.value) return;

	toolTelemetry.trackAddStarted('workflow');

	await createAndOpenWorkflow(projectId, (newWorkflow) => {
		const newRef = workflowToNewToolRef(newWorkflow);
		openConfigForNewRef({
			...newRef,
			name: makeUniqueName(
				newRef.name ?? newWorkflow.name,
				getExistingToolNames(workingTools.value),
			),
		});
	});
}

function openConfigForToolEntry(
	entry: WorkingToolEntry,
	initialTab?: ToolConfigTab,
	draftToolRef?: AgentJsonToolRef,
) {
	const toolRef = entry.ref;
	activeConfigEntry = entry;
	openConfigModal({
		toolRef,
		initialTab,
		draftToolRef,
		projectId: props.data.projectId,
		agentId: props.data.agentId,
		supportsToolApproval: props.data.supportsToolApproval,
		approvalContext: props.data.approvalContext,
		existingToolNames: getExistingToolNames(workingTools.value, toolRef),
		...(toolRef.type !== 'custom' &&
			props.data.guardrails && { guardrails: props.data.guardrails }),
		onConfirm: (updatedRef: AgentJsonToolRef) => {
			workingToolEntries.value = workingToolEntries.value.map((e) =>
				e.localId === entry.localId ? { ...e, ref: updatedRef } : e,
			);
			toolTelemetry.trackEdited(updatedRef);
			commit(
				toolRef.type === 'node' && updatedRef.type === 'node' && toolRef.name !== updatedRef.name
					? { from: toolRef.name, to: updatedRef.name }
					: undefined,
			);
		},
		onRemove: () => {
			workingToolEntries.value = workingToolEntries.value.filter(
				(e) => e.localId !== entry.localId,
			);
			commit();
		},
	});
}

function openConfigForMcpEntry(entry: WorkingMcpServerEntry) {
	if (entry.server.metadata?.nodeTypeName) {
		openConfigForRegistryEntry(entry);
		return;
	}

	const nodeType = resolveMcpNodeType(entry.server);
	if (!nodeType) return;

	openConfigModal({
		kind: 'mcpServer',
		mcpServer: entry.server,
		initialNode: mcpServerToNode(entry.server, nodeType),
		projectId: props.data.projectId,
		agentId: props.data.agentId,
		supportsToolApproval: props.data.supportsToolApproval,
		approvalContext: props.data.approvalContext,
		existingToolNames: getExistingMcpServerNames(workingMcpServers.value, entry.server),
		onConfirm: (updatedServer: AgentJsonMcpServerConfig) => {
			workingMcpServerEntries.value = workingMcpServerEntries.value.map((e) =>
				e.localId === entry.localId ? { ...e, server: updatedServer } : e,
			);
			commit();
		},
		onRemove: () => {
			workingMcpServerEntries.value = workingMcpServerEntries.value.filter(
				(e) => e.localId !== entry.localId,
			);
			commit();
		},
	});
}

function openConfigForRegistryEntry(entry: WorkingMcpServerEntry) {
	openConfigModal({
		kind: 'registryMcpServer',
		mcpServer: entry.server,
		projectId: props.data.projectId,
		supportsToolApproval: props.data.supportsToolApproval,
		approvalContext: props.data.approvalContext,
		existingToolNames: getExistingMcpServerNames(workingMcpServers.value, entry.server),
		onConfirm: (updatedServer: AgentJsonMcpServerConfig) => {
			workingMcpServerEntries.value = workingMcpServerEntries.value.map((candidate) =>
				candidate.localId === entry.localId ? { ...candidate, server: updatedServer } : candidate,
			);
			commit();
		},
		onRemove: () => {
			workingMcpServerEntries.value = workingMcpServerEntries.value.filter(
				(candidate) => candidate.localId !== entry.localId,
			);
			commit();
		},
	});
}

function credentialsFromNode(node: INode): ToolCredentialRef[] {
	return Object.entries(node.credentials ?? {}).flatMap(([authType, cred]) =>
		cred.id ? [{ authType, credentialId: cred.id }] : [],
	);
}

function credentialSubtitle(node: INode): string | undefined {
	const creds = node.credentials ?? {};
	const firstCred = Object.values(creds)[0];
	return firstCred?.name;
}

function connectedToolItem(entry: WorkingToolEntry): ToolConnectionItem | null {
	const { localId, ref } = entry;
	if (ref.type !== 'node') return null;

	const node = toolRefToNode(ref);
	if (!node) return null;
	const nodeType = nodeTypesStore.getNodeType(node.type, node.typeVersion);
	if (!nodeType) return null;

	const item: NodeConnectionItem = {
		id: `tool:${localId}`,
		kind: 'node',
		category: toolCategoryForNodeType(nodeType),
		nodeTypeName: nodeType.name,
		title: node.name,
		description: credentialSubtitle(node) ?? nodeType.description,
		longDescription: nodeType.description,
		status: 'connected',
		iconSource: toToolIconSource(nodeType),
		credentials: credentialsFromNode(node),
		verified: isVerifiedCommunityTool(nodeType),
		restriction: getNodeItemRestriction(nodeType.name),
	};
	return item;
}

// Keep saved actions under Connectors when the experiment hides the actions tab.
function mcpServerCategory(server: McpRegistryServerResponse | undefined): ToolCategoryKey {
	return server?.aiGatewayKind === 'action' && showGatewayActions.value ? 'n8n-connect' : 'mcp';
}

function connectedMcpItem(entry: WorkingMcpServerEntry): ToolConnectionItem | null {
	const registryNodeTypeName = entry.server.metadata?.nodeTypeName;
	if (registryNodeTypeName) {
		const registryServer = mcpCatalog.value.find(
			(server) => server.nodeTypeName === registryNodeTypeName,
		);

		const status = entry.server.credential ? 'connected' : 'disconnected';
		const item: McpServerConnectionItem = {
			id: `mcp:${entry.localId}`,
			kind: 'mcp-server',
			category: mcpServerCategory(registryServer),
			title: entry.server.name,
			description: registryServer?.tagline ?? entry.server.description,
			longDescription: registryServer?.description ?? entry.server.description,
			status,
			...(status === 'disconnected'
				? {
						connectionFailureReason: 'authentication' as const,
					}
				: {}),
			iconSource: registryServer
				? iconForMcpRegistryServer(registryServer.icons, uiStore.appliedTheme)
				: { type: 'icon', name: 'mcp' },
			credentials: registryServer
				? toMcpRegistryCredentialRefs(registryServer, entry.server)
				: [
						{
							authType: entry.server.authentication,
							credentialId: entry.server.credential,
							required: true,
						},
					],
			availableTools: registryServer?.tools.map(toMcpServerTool) ?? [],
			isOfficial: registryServer?.isOfficial,
			freeCredits: isAiGatewayMcpEntry(entry.server),
			settings: entry.server.toolPermissions,
			publisher:
				registryServer && (registryServer.isOfficial || registryServer.websiteUrl)
					? { name: registryServer.title, url: registryServer.websiteUrl }
					: undefined,
			provider: registryServer?.provider,
			version: registryServer?.version,
		};
		return item;
	}

	const nodeType = resolveMcpNodeType(entry.server);
	if (!nodeType) return null;
	const node = mcpServerToNode(entry.server, nodeType);
	const item: NodeConnectionItem = {
		id: `mcp:${entry.localId}`,
		kind: 'node',
		category: 'mcp',
		nodeTypeName: nodeType.name,
		title: entry.server.name,
		description: credentialSubtitle(node) ?? nodeType.description,
		longDescription: nodeType.description,
		status: 'connected',
		iconSource: toToolIconSource(nodeType),
		credentials: credentialsFromNode(node),
		restriction: getNodeItemRestriction(nodeType.name),
	};
	return item;
}

function toMcpServerTool(tool: {
	name: string;
	description?: string;
	category?: 'read' | 'write';
}): McpServerTool {
	return {
		id: tool.name,
		name: tool.name,
		...(tool.description ? { description: tool.description } : {}),
		...(tool.category ? { category: tool.category } : {}),
	};
}

function availableRegistryItem(server: McpRegistryServerResponse): McpServerConnectionItem {
	const credentials = toMcpRegistryCredentialRefs(server);
	return {
		id: `registry:${server.slug}`,
		kind: 'mcp-server',
		category: mcpServerCategory(server),
		title: server.title,
		description: server.tagline,
		longDescription: server.description,
		status: 'none',
		iconSource: iconForMcpRegistryServer(server.icons, uiStore.appliedTheme),
		credentials,
		availableTools: server.tools.map(toMcpServerTool),
		isOfficial: server.isOfficial,
		freeCredits: credentials.some(({ aiGateway }) => aiGateway),
		publisher:
			server.isOfficial || server.websiteUrl
				? { name: server.title, url: server.websiteUrl }
				: undefined,
		provider: server.provider,
		version: server.version,
	};
}

function registryServerForItem(
	item: McpServerConnectionItem,
): McpRegistryServerResponse | undefined {
	if (item.id.startsWith('registry:')) {
		const slug = item.id.slice('registry:'.length);
		return mcpCatalog.value.find((server) => server.slug === slug);
	}
	const nodeTypeName = mcpEntryForItem(item)?.server.metadata?.nodeTypeName;
	return mcpCatalog.value.find((server) => server.nodeTypeName === nodeTypeName);
}

function mcpEntryForItem(item: McpServerConnectionItem): WorkingMcpServerEntry | undefined {
	if (!item.id.startsWith('mcp:')) return undefined;
	const localId = item.id.slice('mcp:'.length);
	return workingMcpServerEntries.value.find((entry) => entry.localId === localId);
}

function isRegistryItem(item: ToolConnectionItem): item is McpServerConnectionItem {
	if (item.kind !== 'mcp-server') return false;
	if (item.id.startsWith('registry:')) return true;
	return mcpEntryForItem(item)?.server.metadata?.nodeTypeName !== undefined;
}

function connectRegistryItem(
	item: McpServerConnectionItem,
	credentialId: string,
	authType: string,
) {
	const registryServer = registryServerForItem(item);
	if (!registryServer) return;
	const auth = toMcpEntryAuth(authType, credentialId);

	const existingEntry = mcpEntryForItem(item);
	if (existingEntry) {
		openConfigForRegistryEntry({
			...existingEntry,
			server: { ...existingEntry.server, ...auth },
		});
		return;
	}

	if (registryServer.aiGatewayKind === 'action') toolTelemetry.trackAddStarted('gateway_action');
	const draft: AgentRegistryMcpDraft = {
		name: makeUniqueName(
			registryServer.title,
			getExistingMcpServerNames(workingMcpServers.value),
			(name, counter) => `${name}-${counter}`,
		),
		description: registryServer.description,
		...auth,
		metadata: { nodeTypeName: registryServer.nodeTypeName },
		toolPermissions: defaultAgentMcpToolPermissions(props.data.supportsToolApproval !== false),
		connectionTimeoutMs: DEFAULT_AGENT_MCP_CONNECTION_TIMEOUT_MS,
	};
	openConfigModal({
		kind: 'registryMcpServer',
		mcpServer: draft,
		projectId: props.data.projectId,
		isNew: true,
		supportsToolApproval: props.data.supportsToolApproval,
		approvalContext: props.data.approvalContext,
		existingToolNames: getExistingMcpServerNames(workingMcpServers.value),
		onConfirm: addMcpServer,
	});
}

async function loadRegistryCatalog() {
	try {
		mcpCatalog.value = await fetchCatalog();
	} catch (error) {
		toast.showError(error, i18n.baseText('generic.unknownError'));
	}
}

const credentialAdapter = createCredentialAdapter(
	registryServerForItem,
	({ authType, credentialId, item }) => {
		void connectRegistryItem(item, credentialId, authType);
	},
);
provide(TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY, credentialAdapter);

function handleCredentialDeleted(credentialId: string) {
	if (configData.value?.kind === 'registryMcpServer') return;
	const removedEntries = workingMcpServerEntries.value.filter(
		({ server }) => server.metadata?.nodeTypeName && server.credential === credentialId,
	);
	if (removedEntries.length === 0) return;
	workingMcpServerEntries.value = workingMcpServerEntries.value.filter(
		({ server }) => !server.metadata?.nodeTypeName || server.credential !== credentialId,
	);
	commit();
}

function handleSelectRegistryCredential(
	item: ToolConnectionItem,
	authType: string,
	credentialId: string,
) {
	if (!isRegistryItem(item)) return;
	connectRegistryItem(item, credentialId, authType);
}

function handleConnectRegistryItem(item: ToolConnectionItem) {
	if (!isRegistryItem(item)) {
		handleRowActivate(item);
		return;
	}
	const credential = item.credentials?.[0];
	if (!credential) return;
	credentialAdapter.openNewCredential(
		credential.authType,
		item,
		item.credentials?.map(({ authType }) => authType),
	);
}

function availableNodeItem(nodeType: INodeTypeDescription): NodeConnectionItem {
	const communityPreview = isCommunityPreviewTool(nodeType);
	return {
		id: `nodeType:${nodeType.name}`,
		kind: 'node',
		category: toolCategoryForNodeType(nodeType),
		nodeTypeName: nodeType.name,
		title: nodeType.displayName.replace(/ Tool$/, ''),
		description: nodeType.description,
		longDescription: nodeType.description,
		status: 'none',
		iconSource: toToolIconSource(nodeType),
		credentials: [],
		verified: isVerifiedCommunityTool(nodeType),
		communityPreview,
		installing: installingToolName.value === nodeType.name,
		installDisabled: communityPreview && !usersStore.isAdminOrOwner,
		restriction: getNodeItemRestriction(nodeType.name),
	};
}

/**
 * Same node, presented in the n8n Connect section: credentials are managed, so
 * it carries the "Free credits" pill and adds without a Connect step. The node
 * still appears under n8n nodes for users who want their own credential.
 */
function n8nConnectNodeItem(nodeType: INodeTypeDescription): NodeConnectionItem {
	return {
		...availableNodeItem(nodeType),
		id: `${N8N_CONNECT_ID_PREFIX}${nodeType.name}`,
		category: 'n8n-connect',
		freeCredits: true,
	};
}

/**
 * Local workflows plus callable workflows other projects own, deduped by id:
 * a workflow shared with the project AND callable by any project shows up in
 * both catalog lists but must appear once.
 */
const attachableWorkflows = computed(() =>
	mergeWorkflowsById(availableWorkflows.value, availableCrossProjectWorkflows.value),
);

function availableWorkflowItem(workflow: IWorkflowDb): WorkflowConnectionItem {
	return {
		id: `workflow:${workflow.id}`,
		kind: 'workflow',
		category: 'workflows',
		workflowId: workflow.id,
		title: workflow.name,
		description: workflow.description ?? undefined,
		status: 'none',
		credentials: [],
	};
}

/**
 * Canvas parity: unofficial verified community tools are not in the AiTool name
 * index, so they surface only while searching, via the same path NodesMode uses
 * for "More from community".
 */
const communitySearchToolTypes = computed<INodeTypeDescription[]>(() => {
	if (!searchQuery.value) return [];

	const hits = filterAndSearchNodes(
		nodeTypesStore.communityNodesAndActions.mergedNodes,
		searchQuery.value,
		{ isAiSubcategory: true, aiConnectionType: NodeConnectionTypes.AiTool },
	);

	const seen = new Set(availableToolTypes.value.map((nodeType) => nodeType.name));
	const previews: INodeTypeDescription[] = [];
	for (const hit of hits) {
		if (hit.type !== 'node') continue;
		// Some hits only resolve by their properties name, not their key.
		const resolved = resolveToolNodeType(hit.key) ?? resolveToolNodeType(hit.properties.name);
		if (!resolved || seen.has(resolved.name) || resolved.hidden || hasInputs(resolved)) continue;
		seen.add(resolved.name);
		previews.push(resolved);
	}
	return previews;
});

/** Gateway-backed subset of the available tools, surfaced in the n8n Connect section. */
const n8nConnectItems = computed<NodeConnectionItem[]>(() =>
	availableToolTypes.value
		.filter((nodeType) => isAiGatewayEligibleNode(nodeType.name))
		.map(n8nConnectNodeItem),
);

/**
 * Keep "All" first (the default tab), and slot the n8n Connect tab right after
 * it — only when the gateway actually offers something to show.
 */
const categories = computed<ToolCategoryKey[]>(() => {
	if (isWorkflow.value) return ['workflows'];

	const baseCategories = BASE_CATEGORIES.filter((category) => category !== 'workflows');
	const hasActions =
		showGatewayActions.value &&
		mcpCatalog.value.some((server) => server.aiGatewayKind === 'action');
	if (n8nConnectItems.value.length === 0 && !hasActions) return baseCategories;
	const [all, ...rest] = baseCategories;
	return [all, 'n8n-connect', ...rest];
});

const items = computed<ToolConnectionItem[]>(() => {
	if (isWorkflow.value) {
		return attachableWorkflows.value.map(availableWorkflowItem);
	}

	const out: ToolConnectionItem[] = [];
	const mcpClientNodeType = availableToolTypes.value.find(
		(nodeType) => nodeType.name === AI_MCP_TOOL_NODE_TYPE,
	);

	for (const item of n8nConnectItems.value) {
		out.push(item);
	}
	const configuredRegistryNodeTypes = new Set(
		workingMcpServerEntries.value.flatMap(({ server }) =>
			server.metadata?.nodeTypeName ? [server.metadata.nodeTypeName] : [],
		),
	);
	for (const entry of workingMcpServerEntries.value) {
		const item = connectedMcpItem(entry);
		if (item) out.push(item);
	}
	if (mcpClientNodeType) {
		out.push(availableNodeItem(mcpClientNodeType));
	}
	for (const server of mcpCatalog.value) {
		// Stored action rows stay while Gateway credits are off, but they cannot run.
		if (server.aiGatewayKind === 'action' && !showGatewayActions.value) continue;
		if (!configuredRegistryNodeTypes.has(server.nodeTypeName)) {
			out.push(availableRegistryItem(server));
		}
	}
	for (const entry of workingToolEntries.value) {
		const item = connectedToolItem(entry);
		if (item) out.push(item);
	}
	for (const nodeType of availableToolTypes.value) {
		if (nodeType.name === AI_MCP_TOOL_NODE_TYPE || isMcpRegistryNodeType(nodeType.name)) continue;
		out.push(availableNodeItem(nodeType));
	}
	for (const nodeType of communitySearchToolTypes.value) {
		if (isMcpRegistryNodeType(nodeType.name)) continue;
		out.push(availableNodeItem(nodeType));
	}
	return out;
});

// Count eligible opens in both groups.
watch(
	() =>
		adoptionNudgesStore.isInExperiment &&
		isOpen.value &&
		!isWorkflow.value &&
		settingsStore.isAiGatewayEnabled,
	(applies) => {
		if (applies) adoptionNudgesStore.trackExposure('agent_tools_modal');
	},
	{ immediate: true },
);

function addActionLabel(item: ToolConnectionItem): string {
	if (item.kind === 'mcp-server') return i18n.baseText('tools.connection.action.connect');
	return i18n.baseText('tools.connection.action.setup');
}

function openRegistryCredentialPicker() {
	credentialPicker.value?.open();
}

function handleOpenDetail(item: ToolConnectionItem) {
	handleRowActivate(item);
}

function handleRowActivate(item: ToolConnectionItem) {
	if (item.disabled) return;
	if (item.status === 'connecting') return;
	const isRestricted = item.kind === 'node' && Boolean(item.restriction);
	if (isRestricted && !hasToolConnection(item.status)) return;
	if (hasToolConnection(item.status)) {
		if (item.id.startsWith('mcp:')) {
			const localId = item.id.slice('mcp:'.length);
			const entry = workingMcpServerEntries.value.find((e) => e.localId === localId);
			if (entry) openConfigForMcpEntry(entry);
			return;
		}
		if (item.id.startsWith('tool:')) {
			const localId = item.id.slice('tool:'.length);
			const entry = workingToolEntries.value.find((e) => e.localId === localId);
			if (!entry) return;
			// Adding another instance of the same service: editing happens via the
			// capabilities chips, so activating a connected node-tool row adds a
			// new instance instead of overwriting the existing tool. A connected
			// n8n Connect managed tool must keep its managed-credential
			// preselection, so route it through the same managed add path.
			const { ref } = entry;
			if (ref.type === 'node' && !isRestricted) {
				const nodeType =
					[...availableToolTypes.value, ...communitySearchToolTypes.value].find(
						(nt) => nt.name === ref.node.nodeType,
					) ?? nodeTypesStore.getNodeType(ref.node.nodeType);
				if (nodeType) {
					const isManaged = Object.values(ref.node.credentials ?? {}).some(
						(credential) => '__aiGatewayManaged' in credential && credential.__aiGatewayManaged,
					);
					void (isManaged ? addManagedNodeTool(nodeType) : handleAddTool(nodeType));
				}
				return;
			}
			openConfigForToolEntry(entry);
		}
		return;
	}

	// The row body activates the same action as the Install button, so a disabled
	// (non-admin) or in-flight install must not be reachable through it.
	if (item.installDisabled || item.installing) return;

	if (item.kind === 'workflow' && item.id.startsWith('workflow:')) {
		const workflowId = item.id.slice('workflow:'.length);
		const workflow = attachableWorkflows.value.find((wf) => wf.id === workflowId);
		if (workflow) void handleAddWorkflow(workflow);
		return;
	}

	if (item.kind === 'node' && item.id.startsWith(N8N_CONNECT_ID_PREFIX)) {
		const nodeTypeName = item.id.slice(N8N_CONNECT_ID_PREFIX.length);
		const nodeType = availableToolTypes.value.find((nt) => nt.name === nodeTypeName);
		if (nodeType) addManagedNodeTool(nodeType);
		return;
	}

	if (item.kind === 'node' && item.id.startsWith('nodeType:')) {
		const nodeTypeName = item.id.slice('nodeType:'.length);
		const nodeType = [...availableToolTypes.value, ...communitySearchToolTypes.value].find(
			(nt) => nt.name === nodeTypeName,
		);
		if (nodeType) void handleAddTool(nodeType);
	}
}
</script>

<template>
	<AgentModalMultiStep
		:open="isOpen"
		:step="currentStep"
		:title="modalTitle"
		:title-error="configContent?.titleError"
		:editable-title="Boolean(configData) && !configIsCustom && !configIsRestricted"
		:show-back="Boolean(configData)"
		:show-footer="Boolean(configData)"
		:busy="isCredentialModalOpen || isCreatingWorkflow"
		:trap-focus="!isCredentialModalOpen"
		:disable-outside-pointer-events="!isCredentialModalOpen"
		data-testid="agent-tools-connection-modal"
		@interact-outside="handleInteractOutside"
		@update:open="isOpen = $event"
		@update:title="updateConfigTitle"
		@back="backToPicker"
	>
		<template v-if="configData" #titlePrefix>
			<AgentToolConfigTitleIcon :data="configData" />
		</template>
		<template v-if="configContent?.headerItem?.credentials?.length" #headerActions>
			<AgentToolConfigCredentialPicker
				ref="credentialPicker"
				:item="configContent.headerItem"
				:adapter="configContent.credentialAdapter"
				:show-connected-icon="Boolean(configData?.onRemove)"
				@select-credential="
					(authType, credentialId) => configContent?.selectCredential(authType, credentialId)
				"
			/>
		</template>

		<ToolsConnectionModal
			v-show="!configData"
			:open="isOpen"
			:items="items"
			:categories="categories"
			:title="pickerTitle"
			:search-placeholder="
				isWorkflow ? i18n.baseText('agents.tools.workflow.search.placeholder') : undefined
			"
			:create-action="
				isWorkflow && canCreateWorkflow
					? {
							category: 'workflows',
							label: i18n.baseText('generic.create.workflow'),
							testId: 'tools-connection-create-workflow',
						}
					: undefined
			"
			:create-action-loading="isCreatingWorkflow"
			:loading="isLoadingCredentials || (!isWorkflow && nodeTypesLoading)"
			:empty-message="isWorkflow ? i18n.baseText('agents.tools.workflow.empty.title') : undefined"
			:no-results-message="
				isWorkflow ? i18n.baseText('agents.tools.workflow.empty.noResults') : undefined
			"
			:connect-label="addActionLabel"
			:group-search-results="!isWorkflow"
			embedded
			show-connect-actions
			persistent-scrollbar
			@update:open="isOpen = $event"
			@update:search-query="searchQuery = $event"
			@connect="handleConnectRegistryItem"
			@open-detail="handleOpenDetail"
			@select-credential="handleSelectRegistryCredential"
			@create="handleCreateWorkflow"
		>
			<template #suggestion-footer>
				<McpRegistrySuggestionFooter
					:prompt="i18n.baseText('agents.tools.suggestion.prompt')"
					:action="i18n.baseText('agents.tools.suggestion.action')"
				/>
			</template>
		</ToolsConnectionModal>

		<AgentToolConfigContent
			v-if="configData"
			:key="configSession"
			ref="configContent"
			:data="configData"
			@credential-deleted="closeModal"
			@update:title="configTitle = $event"
			@update:restricted="configIsRestricted = $event"
			@request-credential-picker="openRegistryCredentialPicker"
			@open-guardrail="handleOpenGuardrail"
		/>

		<template v-if="configData?.onRemove" #footerLeft>
			<N8nButton variant="ghost" data-testid="agent-tool-config-remove" @click="removeConfig">
				<template #icon><N8nIcon icon="trash-2" :size="16" /></template>
				{{ i18n.baseText('agents.builder.tools.remove') }}
			</N8nButton>
		</template>
		<template v-if="configData" #footerActions>
			<N8nButton
				variant="solid"
				:disabled="saveDisabled"
				data-testid="agent-tool-config-save"
				@click="saveConfig"
			>
				{{
					configData?.kind === 'registryMcpServer' && configData.isNew
						? i18n.baseText('agents.builder.tools.add')
						: i18n.baseText('generic.save')
				}}
			</N8nButton>
		</template>
	</AgentModalMultiStep>
</template>
