<script setup lang="ts">
import type {
	McpServerAgentToolCandidate,
	McpServerDetailResponse,
	McpServerResponse,
	McpServerSkillCandidate,
	McpServerToolCandidate,
	McpServerToolDetailResponse,
	McpServerToolDraftField,
	McpServerToolResponse,
	UpdateMcpServerToolDto,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nCallout, N8nText } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { AGENT_BUILDER_VIEW } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { computed, h, onBeforeUnmount, onMounted, ref, useCssModule, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
	draftTool,
	getMcpServer,
	getToolDetail,
	listAgentToolCandidates,
	listSkillCandidates,
	listToolCandidates,
	removeTool,
	updateMcpServer,
	updateTool,
} from '../mcp-servers.api';
import { useMcpServerConnectorSetup } from '../composables/useMcpServerConnectorSetup';
import { MCP_SERVER_TOOL_COUNT_WARNING } from '../mcp-servers.constants';
import { getMcpServerPermissions } from '../mcp-servers.permissions';
import { exposedToolGroups, popularConnectorServers } from '../utils/connector-config';
import { brokenReasonText } from '../utils/tool-broken-reason';
import { CAPABILITY_ROW_ORDER, orderCapabilityRows, type CapabilityRowKind } from './capabilities';
import McpAgentAddModal from './McpAgentAddModal.vue';
import McpNodeToolModal from './McpNodeToolModal.vue';
import McpServerChipRow from './McpServerChipRow.vue';
import McpServerConnectorPicker from './McpServerConnectorPicker.vue';
import McpServerConnectorsPanel from './McpServerConnectorsPanel.vue';
import McpServerConnectorViewModal from './McpServerConnectorViewModal.vue';
import McpServerCustomConnectorModal from './McpServerCustomConnectorModal.vue';
import McpServerDescriptionPanel from './McpServerDescriptionPanel.vue';
import McpServerPanel from './McpServerPanel.vue';
import McpServerSkillDialog from './McpServerSkillDialog.vue';
import McpServerToolChip from './McpServerToolChip.vue';
import McpServerToolDialog from './McpServerToolDialog.vue';
import McpServerToolsPreview from './McpServerToolsPreview.vue';
import McpSkillAddModal from './McpSkillAddModal.vue';
import McpWorkflowAddModal from './McpWorkflowAddModal.vue';

const PENDING_AGENT_ID_STATE = 'instanceAiPendingAgentId';

const props = defineProps<{
	projectId: string;
	serverId: string;
	/** The instance has the n8n Assistant, so an empty server offers to build with it. */
	assistantAvailable?: boolean;
	/** A new value loads the server again, after the Assistant changed it. */
	refreshKey?: number;
}>();

const emit = defineEmits<{
	'build-with-assistant': [];
	'server-updated': [server: McpServerResponse];
	/** The number of shareable (non-broken) tools, after each load, add, edit, and remove. */
	'tools-changed': [count: number];
}>();

const i18n = useI18n();
const toast = useToast();
const route = useRoute();
const router = useRouter();
const rootStore = useRootStore();
const settingsStore = useSettingsStore();
/** The first load and each reload: only the newest response sets the server. */
const latestFetch = useLatestFetch();
/** Tool modal detail fetches: only the newest response populates the open modal. */
const latestDetailFetch = useLatestFetch();
/** Skill dialog detail fetches: only the newest response populates the open dialog. */
const latestSkillFetch = useLatestFetch();
/** Monotonic sequence for description PATCHes. */
let descriptionSaveSeq = 0;
/** Sequence of the newest description PATCH already applied to `server`. */
let appliedDescriptionSeq = 0;
/** Monotonic session counter for the open tool modal so canceled Generate drafts do not leak. */
let modalSession = 0;
/** Monotonic revision counter for non-persisted Generate drafts pushed into the modal. */
let draftedRevision = 0;
const style = useCssModule();

const server = ref<McpServerDetailResponse | null>(null);
const loading = ref(true);
const descriptionRevision = ref(0);
const savingDescription = ref(false);
const pickerOpen = ref(false);
const candidates = ref<McpServerToolCandidate[]>([]);
const candidatesLoading = ref(false);
const nodePickerOpen = ref(false);
const agentPickerOpen = ref(false);
const agentCandidates = ref<McpServerAgentToolCandidate[]>([]);
const agentCandidatesLoading = ref(false);
const latestAgentCandidatesFetch = useLatestFetch();
const selectedToolId = ref<string | null>(null);
const pickerToReturnTo = ref<McpServerToolResponse['kind'] | null>(null);
/** Tracks the last `?expand=` value already opened so closing the modal does not reopen it. */
const handledExpand = ref('');
/** The tools that the latest reload added. Their chips show a short highlight. */
const highlightedIds = ref(new Set<string>());
/** The fields of the open tool modal for which a "Generate" call runs in the current session. */
const generatingFields = ref(new Set<Exclude<McpServerToolDraftField, 'inputDescription'>>());
/** The tool whose save request is currently in flight. */
const savingToolId = ref<string | null>(null);
/** The tool whose remove request is currently in flight. */
const removingToolId = ref<string | null>(null);
/** Latest non-persisted "Generate" draft for the open tool modal, applied only on Save. */
const draftedName = ref<{ value: string; revision: number } | null>(null);
const draftedDescription = ref<{ value: string; revision: number } | null>(null);
/** The inputs of the open tool modal for which a "Generate" call runs in the current session. */
const generatingInputs = ref(new Set<string>());
/** Latest non-persisted "Generate" draft of each input description, applied only on Save. */
const draftedInputDescriptions = ref<Record<string, { value: string; revision: number }>>({});
/** Loaded inputs, outputs, and source name for the open tool modal. */
const selectedToolDetail = ref<McpServerToolDetailResponse | null>(null);
const selectedToolDetailLoading = ref(false);
const selectedToolDetailError = ref(false);
const skillPickerOpen = ref(false);
const skillCandidates = ref<McpServerSkillCandidate[]>([]);
const skillCandidatesLoading = ref(false);
/** The first page of skill candidates is not complete, so each search asks the backend. */
const skillCandidatesPaged = ref(false);
/** Skill picker fetches: only the newest response fills or closes the picker. */
const latestSkillCandidatesFetch = useLatestFetch();
const selectedSkillId = ref<string | null>(null);
const selectedSkillDetail = ref<McpServerToolDetailResponse | null>(null);
const selectedSkillDetailLoading = ref(false);
const selectedSkillDetailError = ref(false);
/** Tracks the last `?skill=` value already opened so closing the dialog does not reopen it. */
const handledSkill = ref('');

const permissions = computed(() => getMcpServerPermissions(props.projectId));
const canUpdate = computed(() => permissions.value.canUpdate);
const canCreateWorkflow = computed(() => permissions.value.canCreateWorkflow);
const canCreateAgent = computed(() => permissions.value.canCreateAgent);
const canAddAgents = computed(
	() => permissions.value.canAddAgents && settingsStore.isAgentsEnabled,
);
const canBuildWithAssistant = computed(() => canUpdate.value && !!props.assistantAvailable);
const canGenerate = computed(() => canUpdate.value && !!server.value?.toolDraftsAvailable);
const workflowTools = computed(
	() => server.value?.tools.filter((tool) => tool.kind === 'workflow') ?? [],
);
const agentTools = computed(
	() => server.value?.tools.filter((tool) => tool.kind === 'agent') ?? [],
);
const nodeTools = computed(() => server.value?.tools.filter((tool) => tool.kind === 'node') ?? []);
const connectorTools = computed(
	() => server.value?.tools.filter((tool) => tool.kind === 'connector') ?? [],
);
/** The tools that AI clients see, with the allowed tools of each connector. */
const toolGroups = computed(() => exposedToolGroups(server.value?.tools ?? []));
const toolCount = computed(() =>
	toolGroups.value.reduce((count, group) => count + group.names.length, 0),
);
const tooManyTools = computed(() => toolCount.value > MCP_SERVER_TOOL_COUNT_WARNING);
/** The warning names the connector that gives the most tools, where the user can block them. */
const tooManyToolsText = computed(() => {
	const count = String(toolCount.value);
	const largest = toolGroups.value.reduce<(typeof toolGroups.value)[number] | undefined>(
		(top, group) => (!top || group.names.length > top.names.length ? group : top),
		undefined,
	);
	if (!largest?.connector) {
		return i18n.baseText('mcpServers.server.toolSummary.tooMany', { interpolate: { count } });
	}
	return i18n.baseText('mcpServers.server.toolSummary.tooManyFromConnector', {
		interpolate: {
			count,
			connector: largest.title ?? largest.connector,
			connectorCount: String(largest.names.length),
		},
	});
});
const visibleTools = computed(() => [
	...nodeTools.value,
	...workflowTools.value,
	...agentTools.value,
]);
const skillTools = computed(
	() => server.value?.tools.filter((tool) => tool.kind === 'skill') ?? [],
);
const selectedSkill = computed(
	() => skillTools.value.find(({ id }) => id === selectedSkillId.value) ?? null,
);
/** A skill row stores `skill:<id>` as its tool name, so a skill name never blocks a tool name. */
const existingToolNames = computed(() => new Set(visibleTools.value.map((tool) => tool.toolName)));
/** The backend serves no skill while skills are off, so the panel is hidden. */
const skillsEnabled = computed(() => settingsStore.isSkillsEnabled);
const connectorPickerOpen = ref(false);
/** The connector to an MCP server that is not in the registry. `null` adds one. */
const customConnectorTool = ref<McpServerToolResponse | null>(null);
const customConnectorOpen = ref(false);
/** The connector that a person who cannot change the server looks at. */
const viewedConnector = ref<McpServerToolResponse | null>(null);
const connectorViewOpen = ref(false);
/** A new connector cannot take the name of a tool or a connector of the server. */
const takenToolNames = computed(
	() =>
		new Set(
			server.value?.tools.filter((tool) => tool.kind !== 'skill').map((tool) => tool.toolName) ??
				[],
		),
);
function onConnectorAdded(tool: McpServerToolResponse) {
	if (server.value) server.value.tools = [...server.value.tools, tool];
	toast.showMessage({
		type: 'success',
		title: i18n.baseText('mcpServers.connectors.added'),
		message: h('span', { class: style.toastToolName }, tool.toolName),
	});
}
const connectorSetup = useMcpServerConnectorSetup({
	projectId: () => props.projectId,
	serverId: () => props.serverId,
	takenNames: () => takenToolNames.value,
	onAdded: onConnectorAdded,
	onUpdated: (tool) => replaceTool(tool),
	onRemoved: (tool) => {
		if (server.value) server.value.tools = server.value.tools.filter(({ id }) => id !== tool.id);
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('mcpServers.tools.removed'),
			message: h('span', { class: style.toastToolName }, tool.toolName),
		});
	},
});
const { registryServers: connectorServers, registryLoading: connectorServersLoading } =
	connectorSetup;
/** A server without connectors offers the apps that builders add most, for an editor. */
const showConnectorQuickPicks = computed(
	() =>
		server.value !== null &&
		connectorSetup.available &&
		canUpdate.value &&
		connectorTools.value.length === 0,
);
const quickPickServers = computed(() => popularConnectorServers(connectorServers.value));
const addedConnectorNodeTypes = computed(() =>
	connectorTools.value.flatMap((tool) => tool.connector?.metadata?.nodeTypeName ?? []),
);
watch(
	showConnectorQuickPicks,
	(show) => {
		if (show && connectorServers.value.length === 0 && !connectorServersLoading.value) {
			void connectorSetup.loadRegistry({ quiet: true });
		}
	},
	{ immediate: true },
);
const orderedCapabilityRows = computed<CapabilityRowKind[]>(() =>
	orderCapabilityRows(CAPABILITY_ROW_ORDER, {
		tools: nodeTools.value.length,
		workflows: workflowTools.value.length,
		agents: agentTools.value.length,
	}),
);
const selectedTool = computed(
	() => visibleTools.value.find(({ id }) => id === selectedToolId.value) ?? null,
);
const selectedNodeTool = computed(() =>
	selectedTool.value?.kind === 'node' ? selectedTool.value : null,
);
const openedNodeDetail = ref<McpServerToolDetailResponse | null>(null);
watch(selectedToolDetail, (detail) => {
	if (detail && detail.id === selectedNodeTool.value?.id) openedNodeDetail.value = detail;
});
watch(selectedNodeTool, (tool) => {
	if (tool?.id !== openedNodeDetail.value?.id) openedNodeDetail.value = null;
});
const nodeEditOpen = computed({
	get: () => openedNodeDetail.value !== null,
	set: (isOpen) => {
		if (!isOpen) selectedToolId.value = null;
	},
});
function otherNodeNames(toolId?: string) {
	return nodeTools.value.flatMap((tool) =>
		tool.id !== toolId && tool.nodeName ? [tool.nodeName] : [],
	);
}
/**
 * `?tool=<name>` or `?expand=<name>` opens that tool in its modal, for a deep link. The first
 * non-empty parameter wins. `?expand` keeps old links working.
 */
const expandName = computed(() => {
	for (const param of [route?.query.tool, route?.query.expand]) {
		if (typeof param === 'string' && param) return param;
	}
	return '';
});
/** `?skill=<skill name>` opens the read-only dialog of that skill, for the pill on the card. */
const skillParam = computed(() => {
	const param = route?.query.skill;
	return typeof param === 'string' ? param : '';
});

async function loadToolDetail(toolId: string) {
	const isLatest = latestDetailFetch.next();
	selectedToolDetail.value = null;
	selectedToolDetailLoading.value = true;
	selectedToolDetailError.value = false;
	try {
		const detail = await getToolDetail(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			toolId,
		);
		if (!isLatest()) return;
		selectedToolDetail.value = detail;
		const current = server.value?.tools.find(({ id }) => id === detail.id);
		if (current && current.brokenReason !== detail.brokenReason) {
			replaceTool({ ...current, brokenReason: detail.brokenReason });
		}
	} catch (error) {
		if (!isLatest()) return;
		selectedToolDetailError.value = true;
		if (selectedNodeTool.value?.id === toolId && openedNodeDetail.value?.id !== toolId) {
			toast.showError(error, i18n.baseText('mcpServers.tools.loadError'));
			selectedToolId.value = null;
		}
	} finally {
		if (isLatest()) selectedToolDetailLoading.value = false;
	}
}

function resetModalDraftState() {
	modalSession++;
	draftedName.value = null;
	draftedDescription.value = null;
	generatingFields.value = new Set();
	generatingInputs.value = new Set();
	draftedInputDescriptions.value = {};
}

watch(selectedToolId, (toolId) => {
	resetModalDraftState();
	if (!toolId) {
		pickerToReturnTo.value = null;
		latestDetailFetch.next();
		selectedToolDetailLoading.value = false;
		selectedToolDetailError.value = false;
		return;
	}
	void loadToolDetail(toolId);
});

watch(
	[visibleTools, expandName],
	([tools, target]) => {
		if (!target) {
			handledExpand.value = '';
			return;
		}
		if (handledExpand.value === target) return;
		const match = tools.find(({ toolName }) => toolName === target);
		if (!match) return;
		handledExpand.value = target;
		selectedToolId.value = match.id;
	},
	{ immediate: true },
);

watch(
	[skillTools, skillParam],
	([skills, target]) => {
		if (!target) {
			handledSkill.value = '';
			return;
		}
		if (handledSkill.value === target) return;
		const match = skills.find(({ toolName }) => toolName === target);
		if (!match) return;
		handledSkill.value = target;
		selectedSkillId.value = match.id;
	},
	{ immediate: true },
);

watch(selectedSkillId, (skillId) => {
	if (!skillId) {
		latestSkillFetch.next();
		selectedSkillDetail.value = null;
		selectedSkillDetailLoading.value = false;
		selectedSkillDetailError.value = false;
		return;
	}
	void loadSkillDetail(skillId);
});

async function loadSkillDetail(toolId: string) {
	const isLatest = latestSkillFetch.next();
	selectedSkillDetail.value = null;
	selectedSkillDetailLoading.value = true;
	selectedSkillDetailError.value = false;
	try {
		const detail = await getToolDetail(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			toolId,
		);
		if (!isLatest()) return;
		selectedSkillDetail.value = detail;
		// The skill can be moved or deleted after the list loaded, so the row takes the new state.
		const current = server.value?.tools.find(({ id }) => id === detail.id);
		if (current && current.brokenReason !== detail.brokenReason) {
			replaceTool({ ...current, brokenReason: detail.brokenReason });
		}
	} catch {
		if (!isLatest()) return;
		selectedSkillDetailError.value = true;
	} finally {
		if (isLatest()) selectedSkillDetailLoading.value = false;
	}
}

function skillHref(skill: McpServerToolResponse | null): string | null {
	if (!skill?.targetId || skill.brokenReason) return null;
	return router.resolve({
		name: VIEWS.SETTINGS_CONTEXT_SKILLS,
		query: { skillId: skill.targetId },
	}).href;
}

function skillWarningReasons(skill: McpServerToolResponse): string[] {
	if (!skill.brokenReason) return [];
	return [
		i18n.baseText(
			`mcpServers.skills.broken.${skill.brokenReason === 'moved' ? 'moved' : 'deleted'}`,
		),
	];
}

async function openSkillPicker() {
	const isLatest = latestSkillCandidatesFetch.next();
	skillPickerOpen.value = true;
	skillCandidatesLoading.value = true;
	try {
		const page = await listSkillCandidates(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
		);
		if (!isLatest()) return;
		skillCandidates.value = page.candidates;
		skillCandidatesPaged.value = page.more;
	} catch (error) {
		if (!isLatest()) return;
		skillPickerOpen.value = false;
		toast.showError(error, i18n.baseText('mcpServers.skills.picker.loadError'));
	} finally {
		if (isLatest()) skillCandidatesLoading.value = false;
	}
}

/**
 * The picker filters the loaded skills in the browser. When the first page is not complete, a
 * skill that sorts late is not loaded, so the backend searches instead. The search does not set
 * `loading`, because the picker hides its search field while it loads.
 */
async function onSkillSearch(query: string) {
	if (!skillCandidatesPaged.value) return;
	const isLatest = latestSkillCandidatesFetch.next();
	try {
		const page = await listSkillCandidates(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			query.trim() || undefined,
		);
		if (isLatest()) skillCandidates.value = page.candidates;
	} catch (error) {
		if (isLatest()) toast.showError(error, i18n.baseText('mcpServers.skills.picker.loadError'));
	}
}

function workflowHref(workflowId: string, nodeId?: string) {
	return router.resolve({
		name: VIEWS.WORKFLOW,
		params: nodeId ? { workflowId, nodeId } : { workflowId },
	}).href;
}

function agentHref(agentId: string) {
	if (!router.hasRoute(AGENT_BUILDER_VIEW)) return null;
	return router.resolve({
		name: AGENT_BUILDER_VIEW,
		params: { projectId: props.projectId, agentId },
	}).href;
}

function createAgent() {
	const agentId = generateNanoId();
	agentPickerOpen.value = false;
	void router.push({
		name: AGENT_BUILDER_VIEW,
		params: { projectId: props.projectId, agentId },
		state: { [PENDING_AGENT_ID_STATE]: agentId },
	});
}

function sourceHref(tool: McpServerToolResponse | null) {
	if (!tool?.targetId) return null;
	return tool.kind === 'agent' ? agentHref(tool.targetId) : workflowHref(tool.targetId);
}

function toolWarningReasons(tool: McpServerToolResponse): string[] {
	const reasons: string[] = [];
	const broken = brokenReasonText(tool);
	if (broken) reasons.push(broken);
	if (tool.description.trim() === '') {
		reasons.push(i18n.baseText('mcpServers.tools.row.missingDescription'));
	}
	return reasons;
}

function replaceTool(updated: McpServerToolResponse) {
	if (!server.value) return;
	server.value.tools = server.value.tools.map((tool) => (tool.id === updated.id ? updated : tool));
}

async function load() {
	const isLatest = latestFetch.next();
	loading.value = true;
	try {
		const response = await getMcpServer(rootStore.restApiContext, props.projectId, props.serverId);
		if (!isLatest()) return;
		server.value = response;
	} catch (error) {
		if (!isLatest()) return;
		toast.showError(error, i18n.baseText('mcpServers.tools.loadError'));
	} finally {
		if (isLatest()) loading.value = false;
	}
}

/** Loads the server again with no loading state, so the panels stay in place. */
async function reload() {
	const isLatest = latestFetch.next();
	try {
		const next = await getMcpServer(rootStore.restApiContext, props.projectId, props.serverId);
		if (!isLatest()) return;
		// Without a list to compare with, as during the first load, no chip is new.
		const known = server.value ? new Set(server.value.tools.map(({ id }) => id)) : undefined;
		highlightedIds.value = new Set(
			known ? next.tools.filter(({ id }) => !known.has(id)).map(({ id }) => id) : [],
		);
		// A tool that did not change keeps its object, so an open modal does not reset its fields.
		// A skill takes its name and description from the skill, so an edit of the skill does not
		// change `updatedAt` of the row.
		const previous = new Map(server.value?.tools.map((tool) => [tool.id, tool]));
		next.tools = next.tools.map((tool) => {
			const old = previous.get(tool.id);
			return old &&
				old.updatedAt === tool.updatedAt &&
				old.brokenReason === tool.brokenReason &&
				old.toolName === tool.toolName &&
				old.description === tool.description
				? old
				: tool;
		});
		server.value = next;
		if (selectedSkillId.value && !selectedSkill.value) selectedSkillId.value = null;
		if (selectedToolId.value) {
			if (selectedTool.value) {
				void loadToolDetail(selectedToolId.value);
			} else {
				resetModalDraftState();
				latestDetailFetch.next();
				selectedToolId.value = null;
				selectedToolDetail.value = null;
				selectedToolDetailLoading.value = false;
				selectedToolDetailError.value = false;
			}
		}
	} catch (error) {
		if (!isLatest()) return;
		toast.showError(error, i18n.baseText('mcpServers.tools.loadError'));
	} finally {
		// A reload can replace the first load, which then leaves the loading state to it.
		if (isLatest()) loading.value = false;
	}
}

const shareableToolCount = computed(() =>
	server.value ? server.value.tools.filter((tool) => tool.brokenReason === null).length : undefined,
);

watch(shareableToolCount, (count) => {
	if (count !== undefined) emit('tools-changed', count);
});

watch(
	() => props.refreshKey,
	async () => await reload(),
);

async function onDescription(description: string) {
	const current = server.value;
	if (!current) return;
	const seq = ++descriptionSaveSeq;
	savingDescription.value = true;
	try {
		const updated = await updateMcpServer(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			{ description },
		);
		// Keep the newest successful response even when a newer save is in flight and later fails.
		if (seq <= appliedDescriptionSeq) return;
		appliedDescriptionSeq = seq;
		if (server.value && updated.id === server.value.id) {
			server.value = {
				...server.value,
				description: updated.description,
				updatedAt: updated.updatedAt,
			};
		}
		emit('server-updated', updated);
	} catch (error) {
		if (seq !== descriptionSaveSeq) return;
		descriptionRevision.value++;
		toast.showError(error, i18n.baseText('mcpServers.server.description.error'));
	} finally {
		if (seq === descriptionSaveSeq) savingDescription.value = false;
	}
}

async function openPicker() {
	pickerOpen.value = true;
	candidatesLoading.value = true;
	try {
		candidates.value = await listToolCandidates(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
		);
	} catch (error) {
		pickerOpen.value = false;
		toast.showError(error, i18n.baseText('mcpServers.picker.loadError'));
	} finally {
		candidatesLoading.value = false;
	}
}

async function loadAgentCandidates(onError: (error: unknown) => void) {
	const isLatest = latestAgentCandidatesFetch.next();
	try {
		const candidates = await listAgentToolCandidates(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
		);
		if (isLatest()) agentCandidates.value = candidates;
	} catch (error) {
		if (isLatest()) onError(error);
	} finally {
		if (isLatest()) agentCandidatesLoading.value = false;
	}
}

async function openAgentPicker() {
	agentPickerOpen.value = true;
	agentCandidatesLoading.value = true;
	await loadAgentCandidates((error) => {
		agentPickerOpen.value = false;
		toast.showError(error, i18n.baseText('mcpServers.picker.agentsLoadError'));
	});
}

function onVisibilityChange() {
	if (document.visibilityState === 'visible' && agentPickerOpen.value) {
		void loadAgentCandidates(() => {});
	}
}

function openAddedTool(kind: McpServerToolResponse['kind'], targetId: string) {
	const existing = visibleTools.value.find(
		(tool) => tool.kind === kind && tool.targetId === targetId,
	);
	if (!existing) return;
	pickerOpen.value = false;
	agentPickerOpen.value = false;
	pickerToReturnTo.value = kind;
	selectedToolId.value = existing.id;
}

function backToPicker() {
	const kind = pickerToReturnTo.value;
	selectedToolId.value = null;
	void (kind === 'agent' ? openAgentPicker() : openPicker());
}

/** Closes the picker and shows the skill, for a click on a skill that the server has. */
function onOpenAddedSkill(skillId: string) {
	const skill = skillTools.value.find(({ targetId }) => targetId === skillId);
	if (!skill) return;
	skillPickerOpen.value = false;
	selectedSkillId.value = skill.id;
}

function onToolAdded(added: McpServerToolResponse) {
	if (server.value) server.value.tools = [...server.value.tools, added];
}

function onWorkflowCreated(candidate: McpServerToolCandidate) {
	if (candidates.value.some((existing) => existing.workflowId === candidate.workflowId)) return;
	candidates.value = [candidate, ...candidates.value];
}

/** Preview-only draft for one modal field; the builder applies it on Save or discards it on Cancel. */
async function onGenerate(
	tool: McpServerToolResponse,
	field: Exclude<McpServerToolDraftField, 'inputDescription'>,
) {
	if (generatingFields.value.has(field)) return;
	const session = modalSession;
	generatingFields.value = new Set(generatingFields.value).add(field);
	try {
		const { status, tool: drafted } = await draftTool(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			tool.id,
			field,
			{ persist: false },
		);
		if (status === 'drafted' && session === modalSession && selectedToolId.value === tool.id) {
			if (field === 'toolName') {
				draftedName.value = { value: drafted.toolName, revision: ++draftedRevision };
			} else {
				draftedDescription.value = { value: drafted.description, revision: ++draftedRevision };
			}
		}
	} catch (error) {
		if (session === modalSession) {
			toast.showError(error, i18n.baseText('mcpServers.tools.draftError'));
		}
	} finally {
		if (session === modalSession) {
			const after = new Set(generatingFields.value);
			after.delete(field);
			generatingFields.value = after;
		}
	}
}

/** Preview-only draft of one input description; applied on Save, discarded on Cancel. */
async function onGenerateInput(tool: McpServerToolResponse, inputName: string) {
	if (generatingInputs.value.has(inputName)) return;
	const session = modalSession;
	generatingInputs.value = new Set(generatingInputs.value).add(inputName);
	try {
		const { status, inputDescriptions } = await draftTool(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			tool.id,
			'inputDescription',
			{ persist: false, inputName },
		);
		const value = inputDescriptions?.[inputName];
		if (
			status === 'drafted' &&
			value !== undefined &&
			session === modalSession &&
			selectedToolId.value === tool.id
		) {
			draftedInputDescriptions.value = {
				...draftedInputDescriptions.value,
				[inputName]: { value, revision: ++draftedRevision },
			};
		}
	} catch (error) {
		if (session === modalSession) {
			toast.showError(error, i18n.baseText('mcpServers.tools.draftError'));
		}
	} finally {
		if (session === modalSession) {
			const after = new Set(generatingInputs.value);
			after.delete(inputName);
			generatingInputs.value = after;
		}
	}
}

async function onSave(tool: McpServerToolResponse, changes: UpdateMcpServerToolDto) {
	if (savingToolId.value === tool.id) return;
	savingToolId.value = tool.id;
	try {
		const updated = await updateTool(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			tool.id,
			changes,
		);
		replaceTool(updated);
		if (selectedToolId.value === tool.id) selectedToolId.value = null;
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.tools.saveError'));
	} finally {
		if (savingToolId.value === tool.id) savingToolId.value = null;
	}
}

async function openConnectorPicker() {
	connectorPickerOpen.value = true;
	if (connectorServers.value.length === 0) await connectorSetup.loadRegistry();
}

function openCustomConnector(tool: McpServerToolResponse | null) {
	customConnectorTool.value = tool;
	customConnectorOpen.value = true;
}

/** The setup of the connector, to change its tools or its account, or to remove it. */
async function openConnector(tool: McpServerToolResponse) {
	if (!tool.connector) return;
	if (!canUpdate.value) {
		viewedConnector.value = tool;
		connectorViewOpen.value = true;
		return;
	}
	// Only a connector from the MCP registry has a setup in the agent builder.
	if (!tool.connector.metadata?.nodeTypeName) {
		openCustomConnector(tool);
		return;
	}
	if (connectorServers.value.length === 0) await connectorSetup.loadRegistry();
	connectorSetup.edit(tool);
}

function onCustomConnectorSaved(saved: McpServerToolResponse) {
	if (customConnectorTool.value) {
		replaceTool(saved);
		return;
	}
	onConnectorAdded(saved);
}

async function onRemoveCustomConnector() {
	const tool = customConnectorTool.value;
	if (!tool) return;
	await onRemove(tool);
	if (!server.value?.tools.some(({ id }) => id === tool.id)) customConnectorOpen.value = false;
}

async function onRemove(tool: McpServerToolResponse) {
	if (removingToolId.value === tool.id) return;
	removingToolId.value = tool.id;
	try {
		await removeTool(rootStore.restApiContext, props.projectId, props.serverId, tool.id);
		if (server.value) server.value.tools = server.value.tools.filter(({ id }) => id !== tool.id);
		if (selectedToolId.value === tool.id) selectedToolId.value = null;
		if (selectedSkillId.value === tool.id) selectedSkillId.value = null;
		// The toast title capitalizes its first letter, so the exact tool name goes in the message.
		toast.showMessage({
			type: 'success',
			title: i18n.baseText(
				tool.kind === 'skill' ? 'mcpServers.skills.removed' : 'mcpServers.tools.removed',
			),
			message: h('span', { class: style.toastToolName }, tool.toolName),
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.tools.removeError'));
	} finally {
		if (removingToolId.value === tool.id) removingToolId.value = null;
	}
}

onMounted(() => {
	void load();
	document.addEventListener('visibilitychange', onVisibilityChange);
});

onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVisibilityChange));
</script>

<template>
	<div :class="$style.contents" data-test-id="mcp-server-contents">
		<N8nLoading v-if="loading" :rows="3" />
		<template v-else-if="server">
			<McpServerPanel
				v-if="server.tools.length === 0 && canBuildWithAssistant"
				:header="i18n.baseText('mcpServers.assistant.build.title')"
				:description="i18n.baseText('mcpServers.assistant.build.description')"
				data-test-id="mcp-server-build-with-assistant"
			>
				<template #header-actions>
					<N8nButton
						variant="brand"
						size="small"
						icon="n8n-assistant"
						:label="i18n.baseText('mcpServers.assistant.build.button')"
						data-test-id="mcp-server-build-with-assistant-button"
						data-attr="mcp-server-build-with-assistant"
						@click="emit('build-with-assistant')"
					/>
				</template>
			</McpServerPanel>

			<McpServerDescriptionPanel
				:model-value="server.description"
				:can-update="canUpdate"
				:revision="descriptionRevision"
				:saving="savingDescription"
				@update:model-value="onDescription"
			/>

			<!-- The tools of Capabilities and of Connectors, as AI clients see them. -->
			<div v-if="toolCount > 0" :class="$style.toolSummary" data-test-id="mcp-server-tool-summary">
				<McpServerToolsPreview :tools="server?.tools ?? []" />
				<N8nCallout v-if="tooManyTools" theme="warning" data-test-id="mcp-server-too-many-tools">
					{{ tooManyToolsText }}
				</N8nCallout>
			</div>

			<McpServerPanel
				:header="i18n.baseText('mcpServers.server.capabilities.title')"
				:description="i18n.baseText('mcpServers.server.capabilities.hint')"
				data-test-id="mcp-server-capabilities-panel"
			>
				<div :class="$style.rows" data-test-id="mcp-server-capabilities-rows">
					<template v-for="row in orderedCapabilityRows" :key="row">
						<template v-if="row === 'tools'">
							<McpServerChipRow
								v-if="nodeTools.length > 0 || canUpdate"
								:label="i18n.baseText('mcpServers.tools.section.tools')"
								:item-count="nodeTools.length"
								:add-label="i18n.baseText('mcpServers.tools.addTool')"
								add-button-test-id="mcp-server-add-tool"
								add-button-attr="mcp-server-add-tool"
								:hide-add="!canUpdate"
								data-test-id="mcp-server-row-tools"
								@add="nodePickerOpen = true"
							>
								<McpServerToolChip
									v-for="tool in nodeTools"
									:key="tool.id"
									:tool="tool"
									:highlighted="highlightedIds.has(tool.id)"
									:warning-reasons="toolWarningReasons(tool)"
									@click="selectedToolId = tool.id"
								/>
							</McpServerChipRow>
							<N8nText v-else size="small" color="text-light" data-test-id="mcp-server-empty-tools">
								{{ i18n.baseText('mcpServers.tools.empty.tools') }}
							</N8nText>
						</template>
						<template v-else-if="row === 'workflows'">
							<McpServerChipRow
								v-if="workflowTools.length > 0 || canUpdate"
								:label="i18n.baseText('mcpServers.tools.section.workflows')"
								:item-count="workflowTools.length"
								:add-label="i18n.baseText('mcpServers.tools.addWorkflow')"
								add-button-test-id="mcp-server-add-workflow"
								add-button-attr="mcp-server-add-workflow"
								:hide-add="!canUpdate"
								data-test-id="mcp-server-row-workflows"
								@add="openPicker"
							>
								<McpServerToolChip
									v-for="tool in workflowTools"
									:key="tool.id"
									:tool="tool"
									:highlighted="highlightedIds.has(tool.id)"
									:warning-reasons="toolWarningReasons(tool)"
									@click="selectedToolId = tool.id"
								/>
							</McpServerChipRow>
							<N8nText
								v-else
								size="small"
								color="text-light"
								data-test-id="mcp-server-empty-workflows"
							>
								{{ i18n.baseText('mcpServers.tools.empty.workflows') }}
							</N8nText>
						</template>
						<template v-else-if="row === 'agents'">
							<McpServerChipRow
								v-if="agentTools.length > 0 || canAddAgents"
								:label="i18n.baseText('mcpServers.tools.section.agents')"
								:item-count="agentTools.length"
								:add-label="i18n.baseText('mcpServers.tools.addAgent')"
								add-button-test-id="mcp-server-add-agent"
								add-button-attr="mcp-server-add-agent"
								:hide-add="!canAddAgents"
								data-test-id="mcp-server-row-agents"
								@add="openAgentPicker"
							>
								<McpServerToolChip
									v-for="tool in agentTools"
									:key="tool.id"
									:tool="tool"
									:highlighted="highlightedIds.has(tool.id)"
									:warning-reasons="toolWarningReasons(tool)"
									@click="selectedToolId = tool.id"
								/>
							</McpServerChipRow>
							<N8nText
								v-else
								size="small"
								color="text-light"
								data-test-id="mcp-server-empty-agents"
							>
								{{ i18n.baseText('mcpServers.tools.empty.agents') }}
							</N8nText>
						</template>
					</template>
				</div>
			</McpServerPanel>

			<McpServerConnectorsPanel
				v-if="connectorSetup.available && (connectorTools.length > 0 || canUpdate)"
				:connectors="connectorTools"
				:quick-pick-servers="quickPickServers"
				:show-quick-picks="showConnectorQuickPicks"
				:can-update="canUpdate"
				@open="openConnector"
				@add="openConnectorPicker"
				@select="connectorSetup.add"
			/>

			<McpServerPanel
				v-if="skillsEnabled"
				:header="i18n.baseText('mcpServers.skills.title')"
				:description="i18n.baseText('mcpServers.skills.hint')"
				data-test-id="mcp-server-skills-panel"
			>
				<McpServerChipRow
					v-if="skillTools.length > 0 || canUpdate"
					:label="i18n.baseText('mcpServers.skills.title')"
					:item-count="skillTools.length"
					:add-label="i18n.baseText('mcpServers.skills.add')"
					add-button-test-id="mcp-server-add-skill"
					add-button-attr="mcp-server-add-skill"
					:hide-add="!canUpdate"
					data-test-id="mcp-server-row-skills"
					@add="openSkillPicker"
				>
					<McpServerToolChip
						v-for="skill in skillTools"
						:key="skill.id"
						:tool="skill"
						:highlighted="highlightedIds.has(skill.id)"
						:warning-reasons="skillWarningReasons(skill)"
						@click="selectedSkillId = skill.id"
					/>
				</McpServerChipRow>
				<N8nText v-else size="small" color="text-light" data-test-id="mcp-server-empty-skills">
					{{ i18n.baseText('mcpServers.skills.empty') }}
				</N8nText>
			</McpServerPanel>

			<McpServerSkillDialog
				:skill="selectedSkill"
				:detail="selectedSkillDetail"
				:detail-loading="selectedSkillDetailLoading"
				:detail-error="selectedSkillDetailError"
				:can-update="canUpdate"
				:removing="selectedSkill ? removingToolId === selectedSkill.id : false"
				:skill-href="skillHref(selectedSkill)"
				@close="selectedSkillId = null"
				@remove="selectedSkill && onRemove(selectedSkill)"
				@retry-detail="selectedSkill && loadSkillDetail(selectedSkill.id)"
			/>

			<McpSkillAddModal
				v-model:open="skillPickerOpen"
				:project-id="projectId"
				:server-id="serverId"
				:candidates="skillCandidates"
				:loading="skillCandidatesLoading"
				@added="onToolAdded"
				@search="onSkillSearch"
				@open="onOpenAddedSkill"
			/>

			<McpServerToolDialog
				:tool="selectedNodeTool ? null : selectedTool"
				:detail="selectedToolDetail"
				:detail-loading="selectedToolDetailLoading"
				:detail-error="selectedToolDetailError"
				:can-update="canUpdate"
				:can-generate="canGenerate && (selectedTool?.kind !== 'agent' || canAddAgents)"
				:saving="selectedTool ? savingToolId === selectedTool.id : false"
				:removing="selectedTool ? removingToolId === selectedTool.id : false"
				:generating="[...generatingFields]"
				:drafted-name="draftedName"
				:drafted-description="draftedDescription"
				:generating-inputs="[...generatingInputs]"
				:drafted-input-descriptions="draftedInputDescriptions"
				:source-href="sourceHref(selectedTool)"
				:show-back="pickerToReturnTo !== null"
				@close="selectedToolId = null"
				@back="backToPicker"
				@save="selectedTool && onSave(selectedTool, $event)"
				@remove="selectedTool && onRemove(selectedTool)"
				@generate="selectedTool && onGenerate(selectedTool, $event)"
				@generate-input="selectedTool && onGenerateInput(selectedTool, $event)"
				@retry-detail="selectedTool && loadToolDetail(selectedTool.id)"
			/>

			<McpServerConnectorPicker
				v-model:open="connectorPickerOpen"
				:servers="connectorServers"
				:loading="connectorServersLoading"
				:added-node-types="addedConnectorNodeTypes"
				@select="connectorSetup.add"
				@create="openCustomConnector(null)"
			/>
			<McpServerConnectorViewModal v-model:open="connectorViewOpen" :tool="viewedConnector" />
			<McpServerCustomConnectorModal
				v-model:open="customConnectorOpen"
				:project-id="projectId"
				:server-id="serverId"
				:tool="customConnectorTool"
				:taken-names="takenToolNames"
				:can-update="canUpdate"
				:removing="customConnectorTool ? removingToolId === customConnectorTool.id : false"
				@saved="onCustomConnectorSaved"
				@remove="onRemoveCustomConnector"
			/>
			<McpNodeToolModal
				v-model:open="nodePickerOpen"
				:project-id="projectId"
				:server-id="serverId"
				:tool="null"
				:node="null"
				:existing-node-names="otherNodeNames()"
				:can-update="canUpdate"
				@saved="onToolAdded"
			/>

			<McpNodeToolModal
				v-model:open="nodeEditOpen"
				:project-id="projectId"
				:server-id="serverId"
				:tool="selectedNodeTool"
				:node="openedNodeDetail?.node ?? null"
				:existing-node-names="otherNodeNames(selectedNodeTool?.id)"
				:can-update="canUpdate"
				:removing="selectedNodeTool ? removingToolId === selectedNodeTool.id : false"
				@saved="replaceTool"
				@remove="selectedNodeTool && onRemove(selectedNodeTool)"
			/>

			<McpWorkflowAddModal
				v-model:open="pickerOpen"
				:project-id="projectId"
				:server-id="serverId"
				:candidates="candidates"
				:loading="candidatesLoading"
				:can-create-workflow="canCreateWorkflow"
				:can-generate="canGenerate"
				:existing-tool-names="existingToolNames"
				:workflow-href="workflowHref"
				@added="onToolAdded"
				@workflow-created="onWorkflowCreated"
				@edit="openAddedTool('workflow', $event)"
			/>

			<McpAgentAddModal
				v-model:open="agentPickerOpen"
				:project-id="projectId"
				:server-id="serverId"
				:candidates="agentCandidates"
				:loading="agentCandidatesLoading"
				:can-create-agent="canCreateAgent && router.hasRoute(AGENT_BUILDER_VIEW)"
				:can-generate="canGenerate"
				:existing-tool-names="existingToolNames"
				:agent-href="agentHref"
				@added="onToolAdded"
				@edit="openAddedTool('agent', $event)"
				@create-agent="createAgent"
			/>
		</template>
	</div>
</template>

<style lang="scss" module>
.contents {
	display: flex;
	flex: 0 0 auto;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	padding-bottom: var(--spacing--2xl);
}

.rows {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
}

.toolSummary {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	width: 100%;

	> :last-child:not(:first-child) {
		align-self: stretch;
	}
}

.toastToolName {
	font-family: var(--font-family--monospace);
	overflow-wrap: anywhere;
}
</style>
