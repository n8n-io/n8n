<script setup lang="ts">
import type {
	McpServerAgentToolCandidate,
	McpServerApp,
	McpServerDetailResponse,
	McpServerResponse,
	McpServerToolCandidate,
	McpServerToolDetailResponse,
	McpServerToolDraftField,
	McpServerToolResponse,
	McpServerUrlTarget,
	UpdateMcpServerToolDto,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { AGENT_BUILDER_VIEW } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { computed, h, onBeforeUnmount, onMounted, ref, useCssModule, watch } from 'vue';
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from 'vue-router';

import {
	addSkills,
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
import { getMcpServerPermissions } from '../mcp-servers.permissions';
import { appTools } from '../utils/app-tools';
import { urlTargetFor } from '../utils/server-url-target';
import { brokenReasonText } from '../utils/tool-broken-reason';
import McpAgentAddModal from './McpAgentAddModal.vue';
import McpNodeToolModal from './McpNodeToolModal.vue';
import McpServerCapabilitySubSection from './McpServerCapabilitySubSection.vue';
import McpServerDescriptionPanel from './McpServerDescriptionPanel.vue';
import McpServerFilesSection from './McpServerFilesSection.vue';
import McpServerPanel from './McpServerPanel.vue';
import McpServerSkillDialog from './McpServerSkillDialog.vue';
import McpServerToolChip from './McpServerToolChip.vue';
import McpServerToolDialog from './McpServerToolDialog.vue';
import McpServerUrlField from './McpServerUrlField.vue';
import McpWorkflowAddModal from './McpWorkflowAddModal.vue';

const PENDING_AGENT_ID_STATE = 'instanceAiPendingAgentId';

const props = defineProps<{
	projectId: string;
	serverId: string;
	canUseTestUrl: boolean;
	/** The instance has the n8n Assistant, so an empty server offers to build with it. */
	assistantAvailable?: boolean;
	/** A new value loads the server again, after the Assistant changed it. */
	refreshKey?: number;
	/** The page of an app. Without it, an app opens in place with `open-app`. */
	appRoute?: (appId: string) => RouteLocationRaw;
}>();

const emit = defineEmits<{
	'build-with-assistant': [prompt?: string];
	'server-updated': [server: McpServerResponse];
	/** The number of shareable (non-broken) tools, after each load, add, edit, and remove. */
	'tools-changed': [count: number];
	/** A tool add, edit, or remove moved the draft, so the publish state of the server changed. */
	'draft-changed': [];
	/** The user picked an app, and there is no `appRoute` to link to. */
	'open-app': [appId: string];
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
const latestChangesFetch = useLatestFetch();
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
/** The URL that the user picked in the "Server URL" panel. Without a pick, the default of the server applies. */
const pickedUrlTarget = ref<McpServerUrlTarget | null>(null);
const urlTarget = computed<McpServerUrlTarget>({
	get: () => (server.value ? urlTargetFor(server.value, pickedUrlTarget.value) : 'preview'),
	set: (target) => {
		pickedUrlTarget.value = target;
	},
});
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
const selectedSkillId = ref<string | null>(null);
const selectedSkillDetail = ref<McpServerToolDetailResponse | null>(null);
const selectedSkillDetailLoading = ref(false);
const selectedSkillDetailError = ref(false);
/** Tracks the last `?skill=` value already opened so closing the dialog does not reopen it. */
const handledSkill = ref('');
/** Aborts when the user leaves this tab, so a skill that still loads does not open after that. */
const leftTab = new AbortController();

const permissions = computed(() => getMcpServerPermissions(props.projectId));
const serverPublished = computed(() => server.value?.publishState.status === 'published');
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
/** The backend serves no skill while skills are off, so the group is hidden. */
const skillsEnabled = computed(() => settingsStore.isSkillsEnabled);
/** Files need the knowledge module, which sends its settings only while it is active. */
const filesEnabled = computed(() => settingsStore.moduleSettings.knowledge !== undefined);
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
		void openSkill(match);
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

/**
 * Opens a skill in the skill editor of the shell, the same one as in the Skills hub. A broken
 * skill, or a skill the editor cannot load, opens in the dialog of the server, which can remove it.
 */
async function openSkill(skill: McpServerToolResponse) {
	const viewer = capabilityRegistry.tryUse(capabilities.skillViewer);
	if (viewer && skill.targetId && !skill.brokenReason) {
		const opened = await viewer.open({
			skillId: skill.targetId,
			signal: leftTab.signal,
			...(canUpdate.value
				? {
						onRemove: async () => await onRemove(skill),
						removeLabel: i18n.baseText('mcpServers.skills.remove'),
					}
				: {}),
		});
		if (opened) return;
	}
	selectedSkillId.value = skill.id;
}

/** Opens the "Add skill" modal of the agent builder. It can also create a skill for the server. */
async function openSkillPicker() {
	await capabilityRegistry.use(capabilities.skillPicker).open({
		target: 'mcp_server',
		projectId: props.projectId,
		listSkills: async () => {
			const { candidates } = await listSkillCandidates(
				rootStore.restApiContext,
				props.projectId,
				props.serverId,
			);
			return candidates.map(({ skillId, name, description, scope }) => ({
				id: skillId,
				name,
				description,
				scope,
			}));
		},
		getAttachedSkills: () =>
			skillTools.value.flatMap(({ targetId, toolName }) =>
				targetId ? [{ id: targetId, name: toolName }] : [],
			),
		onAttach: addSkill,
	});
}

async function addSkill(skillId: string) {
	try {
		const [added] = await addSkills(rootStore.restApiContext, props.projectId, props.serverId, [
			skillId,
		]);
		if (added) onToolAdded(added);
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.skills.addError'));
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

/**
 * Tells the page that the draft changed, and loads the pencil of each chip again. A save answers
 * with the tool, but only the list compares the draft with the published version.
 */
function onDraftSaved() {
	emit('draft-changed');
	void refreshUnpublishedChanges();
}

async function refreshUnpublishedChanges() {
	const isLatest = latestChangesFetch.next();
	try {
		const next = await getMcpServer(rootStore.restApiContext, props.projectId, props.serverId);
		if (!isLatest() || !server.value) return;
		// The publish state decides the default URL: a draft with changes shows the Test URL.
		server.value.publishState = next.publishState;
		server.value.draftVersionId = next.draftVersionId;
		server.value.apps = next.apps;
		const changes = new Map(next.tools.map((tool) => [tool.id, tool.unpublishedChange]));
		server.value.tools = server.value.tools.map((tool) => {
			const change = changes.get(tool.id);
			return change === undefined || change === tool.unpublishedChange
				? tool
				: { ...tool, unpublishedChange: change };
		});
	} catch {
		// The chips keep their pencils. The next load sets them again.
	}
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
	latestChangesFetch.invalidate();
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
				old.description === tool.description &&
				old.unpublishedChange === tool.unpublishedChange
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
				publishState: updated.publishState,
			};
		}
		emit('server-updated', updated);
		// A description save moves the draft but does not return its apps.
		if (server.value?.apps?.length) await reload();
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

function onNodeToolSaved(updated: McpServerToolResponse) {
	replaceTool(updated);
	onDraftSaved();
}

function onToolAdded(added: McpServerToolResponse) {
	if (server.value) server.value.tools = [...server.value.tools, added];
	onDraftSaved();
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

/** The tools that open an app, for the line under its name. */
function appSummary(app: McpServerApp) {
	const entries = appTools(app, server.value?.tools ?? [])
		.filter(({ entry }) => entry)
		.map(({ name }) => name);
	return entries.length
		? i18n.baseText('mcpServers.apps.opensFrom', { interpolate: { tools: entries.join(', ') } })
		: i18n.baseText('mcpServers.apps.noEntry');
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
		onDraftSaved();
		if (selectedToolId.value === tool.id) selectedToolId.value = null;
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.tools.saveError'));
	} finally {
		if (savingToolId.value === tool.id) savingToolId.value = null;
	}
}

async function onRemove(tool: McpServerToolResponse) {
	if (removingToolId.value === tool.id) return;
	removingToolId.value = tool.id;
	try {
		await removeTool(rootStore.restApiContext, props.projectId, props.serverId, tool.id);
		if (server.value) server.value.tools = server.value.tools.filter(({ id }) => id !== tool.id);
		onDraftSaved();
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

onBeforeUnmount(() => {
	document.removeEventListener('visibilitychange', onVisibilityChange);
	leftTab.abort();
});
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

			<McpServerPanel
				:header="i18n.baseText('mcpServers.serverUrl.title')"
				data-test-id="mcp-server-url-panel"
			>
				<McpServerUrlField
					v-model:target="urlTarget"
					:server="server"
					:can-use-test-url="canUseTestUrl"
				/>
			</McpServerPanel>

			<McpServerDescriptionPanel
				:model-value="server.description"
				:can-update="canUpdate"
				:revision="descriptionRevision"
				:saving="savingDescription"
				@update:model-value="onDescription"
			/>

			<McpServerPanel
				:header="i18n.baseText('mcpServers.apps.title')"
				:description="i18n.baseText('mcpServers.apps.description')"
				data-test-id="mcp-server-apps-panel"
			>
				<template v-if="canBuildWithAssistant" #header-actions>
					<N8nButton
						variant="outline"
						size="small"
						icon="n8n-assistant"
						:label="i18n.baseText('mcpServers.apps.build')"
						@click="emit('build-with-assistant', i18n.baseText('mcpServers.apps.prompt'))"
					/>
				</template>
				<ul v-if="server.apps?.length" :class="$style.apps" data-test-id="mcp-server-apps">
					<li v-for="app in server.apps" :key="app.id">
						<component
							:is="appRoute ? RouterLink : 'button'"
							v-bind="appRoute ? { to: appRoute(app.id) } : { type: 'button' }"
							:class="$style.app"
							data-test-id="mcp-server-app-row"
							data-attr="mcp-server-app-row"
							v-on="appRoute ? {} : { click: () => emit('open-app', app.id) }"
						>
							<span :class="$style.appIcon" aria-hidden="true">
								<N8nIcon icon="app-window" size="large" />
							</span>
							<span :class="$style.appCopy">
								<N8nText size="small" bold color="text-dark" :class="$style.appText">
									{{ app.name }}
								</N8nText>
								<N8nText size="small" color="text-light" :class="$style.appText">
									{{ appSummary(app) }}
								</N8nText>
							</span>
							<N8nIcon icon="chevron-right" :class="$style.appChevron" />
						</component>
					</li>
				</ul>
				<N8nText v-else size="small" color="text-light" data-test-id="mcp-server-apps-empty">
					{{
						i18n.baseText(
							canBuildWithAssistant ? 'mcpServers.apps.empty.assistant' : 'mcpServers.apps.empty',
						)
					}}
				</N8nText>
			</McpServerPanel>

			<McpServerPanel
				:header="i18n.baseText('mcpServers.server.capabilities.title')"
				header-visibility="visually-hidden"
				:padded="false"
				data-test-id="mcp-server-capabilities-panel"
			>
				<McpServerCapabilitySubSection
					:title="i18n.baseText('mcpServers.tools.section.tools')"
					:description="i18n.baseText('mcpServers.tools.section.tools.description')"
					:item-count="nodeTools.length"
					:add-label="i18n.baseText('mcpServers.tools.addTool')"
					add-button-test-id="mcp-server-add-tool"
					add-button-attr="mcp-server-add-tool"
					:hide-add="!canUpdate"
					:empty-text="i18n.baseText('mcpServers.tools.empty.tools')"
					empty-test-id="mcp-server-empty-tools"
					data-test-id="mcp-server-row-tools"
					@add="nodePickerOpen = true"
				>
					<McpServerToolChip
						v-for="tool in nodeTools"
						:key="tool.id"
						:tool="tool"
						:highlighted="highlightedIds.has(tool.id)"
						:warning-reasons="toolWarningReasons(tool)"
						:server-published="serverPublished"
						@click="selectedToolId = tool.id"
					/>
				</McpServerCapabilitySubSection>

				<McpServerCapabilitySubSection
					v-if="skillsEnabled"
					:title="i18n.baseText('mcpServers.skills.title')"
					:description="i18n.baseText('mcpServers.skills.hint')"
					:item-count="skillTools.length"
					:add-label="i18n.baseText('mcpServers.skills.add')"
					add-button-test-id="mcp-server-add-skill"
					add-button-attr="mcp-server-add-skill"
					:hide-add="!canUpdate"
					:empty-text="i18n.baseText('mcpServers.skills.empty')"
					empty-test-id="mcp-server-empty-skills"
					data-test-id="mcp-server-row-skills"
					@add="openSkillPicker"
				>
					<McpServerToolChip
						v-for="skill in skillTools"
						:key="skill.id"
						:tool="skill"
						:highlighted="highlightedIds.has(skill.id)"
						:warning-reasons="skillWarningReasons(skill)"
						:server-published="serverPublished"
						@click="openSkill(skill)"
					/>
				</McpServerCapabilitySubSection>

				<McpServerCapabilitySubSection
					:title="i18n.baseText('mcpServers.tools.section.workflows')"
					:description="i18n.baseText('mcpServers.tools.section.workflows.description')"
					:item-count="workflowTools.length"
					:add-label="i18n.baseText('mcpServers.tools.addWorkflow')"
					add-button-test-id="mcp-server-add-workflow"
					add-button-attr="mcp-server-add-workflow"
					:hide-add="!canUpdate"
					:empty-text="i18n.baseText('mcpServers.tools.empty.workflows')"
					empty-test-id="mcp-server-empty-workflows"
					data-test-id="mcp-server-row-workflows"
					@add="openPicker"
				>
					<McpServerToolChip
						v-for="tool in workflowTools"
						:key="tool.id"
						:tool="tool"
						:highlighted="highlightedIds.has(tool.id)"
						:warning-reasons="toolWarningReasons(tool)"
						:server-published="serverPublished"
						@click="selectedToolId = tool.id"
					/>
				</McpServerCapabilitySubSection>

				<McpServerCapabilitySubSection
					:title="i18n.baseText('mcpServers.tools.section.agents')"
					:description="i18n.baseText('mcpServers.tools.section.agents.description')"
					:item-count="agentTools.length"
					:add-label="i18n.baseText('mcpServers.tools.addAgent')"
					add-button-test-id="mcp-server-add-agent"
					add-button-attr="mcp-server-add-agent"
					:hide-add="!canAddAgents"
					:empty-text="i18n.baseText('mcpServers.tools.empty.agents')"
					empty-test-id="mcp-server-empty-agents"
					data-test-id="mcp-server-row-agents"
					@add="openAgentPicker"
				>
					<McpServerToolChip
						v-for="tool in agentTools"
						:key="tool.id"
						:tool="tool"
						:highlighted="highlightedIds.has(tool.id)"
						:warning-reasons="toolWarningReasons(tool)"
						:server-published="serverPublished"
						@click="selectedToolId = tool.id"
					/>
				</McpServerCapabilitySubSection>

				<McpServerFilesSection
					v-if="filesEnabled"
					:project-id="projectId"
					:server-id="serverId"
					:can-update="canUpdate"
				/>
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
				@saved="onNodeToolSaved"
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
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/utils';

.contents {
	display: flex;
	flex: 0 0 auto;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	padding-bottom: var(--spacing--2xl);
}

.apps {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.app {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	width: 100%;
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius--lg);
	background: light-dark(var(--background--surface), var(--background--subtle));
	color: inherit;
	font-family: inherit;
	text-align: start;
	text-decoration: none;
	cursor: pointer;

	&:hover {
		background-color: var(--background--hover);
	}

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}
}

.appIcon {
	display: flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	width: var(--height--xl);
	height: var(--height--xl);
	border-radius: var(--radius);
	background-color: var(--background--subtle);
	color: var(--text-color);
}

.appCopy {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	flex: 1;
	min-width: 0;
}

.appText {
	@include utils.utils-ellipsis;
}

.appChevron {
	flex-shrink: 0;
	color: var(--text-color--subtler);
}

.toastToolName {
	overflow-wrap: anywhere;
}
</style>
