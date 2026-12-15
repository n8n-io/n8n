<script setup lang="ts">
import cloneDeep from 'lodash/cloneDeep';
import isEqual from 'lodash/isEqual';
import { computed, nextTick, onMounted, ref, useCssModule, useTemplateRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { I18nT } from 'vue-i18n';
import { useEventListener } from '@vueuse/core';
import {
	AGENT_SKILL_DESCRIPTION_MAX_LENGTH,
	AGENT_SKILL_INSTRUCTIONS_MAX_LENGTH,
	AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH,
	AGENT_SKILL_BINARY_CONTENT_MAX_LENGTH,
	AGENT_SKILL_REFERENCE_MAX_COUNT,
	formatSkillWorkflowMention,
	MCP_SKILLS_EXTENSION_FLAG,
	skillNameKey,
	type AgentSkillAvailability,
	type ProjectIcon,
	type SkillCreateMethod,
	type SkillTelemetryContext,
	type SkillDetail,
	type SkillListItem,
	type SkillSyncedFrom,
	type SkillUsedBy,
	type SkillVersionDetail,
	type SkillWorkflowMention,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCallout,
	N8nDropdownMenu,
	N8nFormInput,
	N8nIcon,
	N8nIconButton,
	N8nSwitch,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import type { DropdownMenuItemProps, IconName, IconOrEmoji } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';

import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import {
	getSkillCatalogTargets,
	preferenceUserName,
} from '@/features/settings/context/context.utils';
import SkillScopeBadge from '@/features/settings/context/components/SkillScopeBadge.vue';
import SkillMoveDialog from '@/features/settings/context/components/SkillMoveDialog.vue';
import { useSkillSyncEnabled } from '@/features/settings/context/composables/useSkillSyncEnabled';
import { parseScope } from '@/features/settings/context/skills.utils';
import {
	skillNavigationQuery,
	useSkillTelemetry,
} from '@/features/settings/context/skills.telemetry';
import { sourceLineOf } from '@/features/settings/context/skillSourceReview.utils';
import { useMessage } from '@/app/composables/useMessage';
import { MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { WORKFLOWS_IN_SKILLS_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useSkillWorkflowScopeRule } from '../composables/useSkillWorkflowScopeRule';
import { useUIStore } from '@/app/stores/ui.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import ToolsConnectionModal from '@/features/shared/toolsConnection/ToolsConnectionModal.vue';
import {
	RECOMMENDED_SKILLS,
	type RecommendedSkillId,
} from '@/experiments/recommendedSkills/recommendedSkills';
import { useRecommendedSkillsExperiment } from '@/experiments/recommendedSkills/useRecommendedSkillsExperiment';
import { useRecommendedSkillLoader } from '@/experiments/recommendedSkills/useRecommendedSkillLoader';
import RecommendedSkillSource from '@/experiments/recommendedSkills/components/RecommendedSkillSource.vue';
import type {
	SkillConnectionItem,
	ToolCategoryKey,
	ToolConnectionItem,
} from '@/features/shared/toolsConnection/types';
import {
	getAgentSkillWorkflowAccess,
	getSkillDetail,
	listAttachableSkills,
} from '@/features/agents/composables/useAgentApi';
import { useSkillVersions } from '../composables/useSkillVersions';
import { useSkillWorkflowMentionNames } from '@/features/agents/composables/useSkillWorkflowMentionNames';
import { useAgentTelemetry } from '../composables/useAgentTelemetry';
import type { AgentSkill } from '../types';
import {
	moveBlockedMessage,
	normalizeAgentSkillForSave,
	type SkillMoveTarget,
} from '../utils/agentSkill';
import AgentSkillFileNav from './AgentSkillFileNav.vue';
import AgentSkillInlineShell from './AgentSkillInlineShell.vue';
import AgentSkillUpload from './AgentSkillUpload.vue';
import AgentSkillViewer from './AgentSkillViewer.vue';
import AgentModalMultiStep from './modals/AgentModalMultiStep.vue';
import SkillVersionDiff from './skillVersions/SkillVersionDiff.vue';
import SkillVersionTimeline from './skillVersions/SkillVersionTimeline.vue';

const SKILL_FILE = 'SKILL.md';

export type AgentSkillModalScopeOption = {
	value: string;
	label: string;
	icon: IconName;
	/** The project's own icon, which the scope badge shows instead of `icon`. */
	projectIcon?: ProjectIcon | null;
	/** Where the option puts the skill, so the modal can warn when agents would lose it. */
	target?: SkillMoveTarget;
};

/** What a failed `onConfirm` returns. The modal stays open and shows `nameError` on the name. */
export type AgentSkillConfirmFailure = { saved: false; nameError?: string };

/** What a create can return to name the new skill. The modal closes. */
export type AgentSkillConfirmSuccess = { saved: true; skillId: string };

/** `undefined` closes the modal. A callback without a `return` gives it. */
export type AgentSkillConfirmResult =
	| AgentSkillConfirmFailure
	| AgentSkillConfirmSuccess
	| undefined;

/**
 * What `onMove` returns. A failed move keeps the move dialog open. `reason` blocks that
 * destination in the dialog, for example when it already has a skill with the name.
 */
export type AgentSkillMoveResult = { moved: true } | { moved: false; reason?: string };

/** A skill as the picker lists it. */
export type AttachableSkill = Pick<SkillListItem, 'id' | 'name' | 'description' | 'scope'>;

export type AgentSkillModalData = {
	/** Set when opened from an agent. Absent when opened from Settings > Context > Skills. */
	projectId?: string;
	agentId?: string;
	skill?: AgentSkill;
	skillId?: string;
	/** Create only: opens the form at once, without the upload step. */
	initialStep?: 'manual';
	/** Create only: how the caller got `skill`, such as a folder that the user uploaded. */
	initialMethod?: SkillCreateMethod;
	/**
	 * Names of the agent's other skills, so a duplicate name blocks save while
	 * the modal is still open — skill names must be unique per agent.
	 */
	existingSkillNames?: string[];
	skillRefsEnabled?: boolean;
	getAttachedSkills?: () => Array<{ id: string; name: string }>;
	/** The agent's project as the user knows it. Names the picker tab and the "available to" option. */
	projectLabel?: string;
	canCreateInstanceSkills?: boolean;
	/**
	 * Settings only: where the skill can be added. On create the user picks one and the
	 * value comes back in `onConfirm`. The agent builder uses `availableTo` instead.
	 */
	scopeOptions?: AgentSkillModalScopeOption[];
	initialScope?: string;
	/** Settings only: the saved project's type, even when the project is not listed. */
	projectType?: SkillDetail['projectType'];
	/** Settings only: the saved project's icon, even when the project is not listed. */
	projectIcon?: SkillDetail['projectIcon'];
	/** Settings only. Absent disables Assistant availability editing for every scope. */
	availableToAssistant?: boolean;
	availableToMCP?: boolean;
	/**
	 * A default name that no skill in the scope has yet, as new workflows get one. Called
	 * when the user starts a skill by hand, with the Settings scope value or, in the agent
	 * builder, the "available to" value.
	 */
	getDefaultName?: (scope: string) => Promise<string>;
	/** Locks the scope field and explains why in a tooltip. */
	scopeLockedReason?: string;
	/** Settings only: the agents that use the skill, to warn about a scope that drops them. */
	usedBy?: SkillUsedBy;
	/** Shows the skill without edit controls, for a user who can use but not change it. */
	readOnly?: boolean;
	/** Set for a skill synced from a source: its content is read-only and changes in the source. */
	syncedFrom?: SkillSyncedFrom;
	/** The agent the modal was opened from, for "Add to <agent>" in the header menu. */
	agentName?: string;
	/**
	 * Settings only: deletes the skill. The caller asks for confirmation and closes the
	 * modal. Absent hides "Delete skill" from the header menu.
	 */
	onDelete?: (id: string) => void | Promise<void>;
	/** Why "Delete skill" is disabled, for example because agents use the skill. */
	deleteDisabledReason?: string;
	/**
	 * Settings only: stops syncing a synced skill. The caller asks for confirmation and
	 * closes the modal. Absent, or a skill the user may not stop syncing, hides the action.
	 */
	onStopSyncing?: (id: string) => void | Promise<void>;
	/** The latest version of a saved hub skill. Set means the skill has versions to show. */
	latestVersion?: number;
	/** Opens the editor with the Versions panel shown ("Version history" in Settings). */
	initialVersionsOpen?: boolean;
	/** Agent builder: the versions the agent's draft and published agent run. */
	agentVersions?: { draft: number; published: number | null; pinned: boolean };
	/** Agent builder: pins the agent draft to a saved version. The caller reopens the editor. */
	onUseVersion?: (skillId: string, version: SkillVersionDetail) => void;
	/**
	 * Called on Save. A promise keeps the modal open until it settles. It closes unless the
	 * result is an `AgentSkillConfirmFailure`, so a refused save keeps what the user typed.
	 * A restore stays open, so its promise must settle after the new version is saved.
	 */
	onConfirm: (payload: {
		id?: string;
		skill: AgentSkill;
		availableTo?: AgentSkillAvailability;
		scope?: string;
		availableToAssistant?: boolean;
		availableToMCP?: boolean;
		/** Set on create only: whether the user typed the skill or uploaded it. */
		method?: SkillCreateMethod;
		telemetry?: SkillTelemetryContext;
		/** Set when the save restores this older version. */
		restoredFrom?: number;
	}) => AgentSkillConfirmResult | Promise<AgentSkillConfirmResult>;
	/**
	 * Moves a saved skill without a save of its content: the Settings scope value, or the
	 * agent builder's "available to" target. The editor stays open with the user's edits.
	 * Without it, a saved skill cannot move from the editor.
	 */
	onMove?: (destination: string) => Promise<AgentSkillMoveResult>;
	outdated?: boolean;
	onUseLatestVersion?: (id: string) => void;
	onAttach?: (skill: AttachableSkill) => Promise<void>;
	onRemove?: (id: string) => void;
	/**
	 * Set when the picker adds skills to a custom MCP server and not to an agent. It sets the
	 * text of the picker and the source in telemetry.
	 */
	pickerTarget?: 'mcp_server';
	/** The skills that the picker lists. Without it, the picker lists what the agent can attach. */
	listSkills?: () => Promise<AttachableSkill[]>;
};

const props = withDefaults(
	defineProps<{
		modalName?: string;
		data: AgentSkillModalData;
		/** Embeds the editor without modal controls or version history. */
		inline?: boolean;
	}>(),
	{ modalName: '', inline: false },
);

const i18n = useI18n();
const $style = useCssModule();
const message = useMessage();
const uiStore = useUIStore();
const router = useRouter();
const rootStore = useRootStore();
const projectsStore = useProjectsStore();
const { showError, showMessage } = useToast();
const agentTelemetry = useAgentTelemetry();
const modalOpen = computed(
	() => props.inline || uiStore.modalsById[props.modalName]?.open === true,
);

const existingNameKeys = computed(() => {
	const names = props.data.getAttachedSkills
		? props.data.getAttachedSkills().map(({ name }) => name)
		: (props.data.existingSkillNames ?? []);
	return new Set(names.map(skillNameKey));
});

function getDefaultSkillName(): string {
	const baseName = i18n.baseText('agents.builder.skills.defaultName' as BaseTextKey);
	if (!existingNameKeys.value.has(skillNameKey(baseName))) return baseName;

	let suffix = 2;
	while (existingNameKeys.value.has(skillNameKey(`${baseName} ${suffix}`))) suffix += 1;
	return `${baseName} ${suffix}`;
}

function toFormSkill(source: AgentSkill | undefined): AgentSkill {
	return normalizeSkill({
		name: source?.name ?? getDefaultSkillName(),
		description: source?.description ?? '',
		instructions: source?.instructions ?? '',
		...(source?.references ? { references: source.references } : {}),
	});
}

const initialSkill = ref<AgentSkill>(toFormSkill(props.data.skill));
const skill = ref<AgentSkill>(cloneDeep(initialSkill.value));
const posthog = usePostHog();
const { refreshWorkflowMentionNames } = useSkillWorkflowMentionNames();

async function refreshMentionNames() {
	const loaded = initialSkill.value;
	const refreshed = await refreshWorkflowMentionNames(loaded);
	if (refreshed === loaded || initialSkill.value !== loaded || !isEqual(skill.value, loaded))
		return;
	initialSkill.value = refreshed;
	skill.value = cloneDeep(refreshed);
}
const submitted = ref(false);
const formIsValid = ref(false);
const selectedPath = ref(SKILL_FILE);
const isEditing = computed(() => !!props.data.skillId);
// An upload lands on the edit step like a saved skill does, so the step alone cannot tell.
const createMethod = ref<SkillCreateMethod>(props.data.initialMethod ?? 'manual');
const forMcpServer = props.data.pickerTarget === 'mcp_server';
// Server use must not count as agent use in telemetry.
const pickerSource = forMcpServer ? 'mcp_server_picker' : 'agent_picker';
const recommendedEntryPoint = forMcpServer ? 'mcp_server_skill_modal' : 'agent_skill_modal';
const skillTelemetry = useSkillTelemetry(pickerSource);
const manageSources = forMcpServer
	? ({ discover: 'mcp_server_picker_discover', manage: 'mcp_server_picker_manage' } as const)
	: ({ discover: 'agent_picker_discover', manage: 'agent_picker_manage' } as const);
const createTelemetry = ref<SkillTelemetryContext>();
const hasPicker = !props.data.skillId && !!props.data.skillRefsEnabled && !!props.data.onAttach;
// The caller chose "Create manually", so there is no upload step to go back to.
const startsManual =
	!props.data.skill && !props.data.skillId && props.data.initialStep === 'manual';
const step = ref<'select' | 'preview' | 'upload' | 'manual' | 'edit'>(
	props.data.skill || props.data.skillId
		? 'edit'
		: startsManual
			? 'manual'
			: hasPicker
				? 'select'
				: 'upload',
);
/** The form steps show the scope badge, the header menu and "Close" instead of "Cancel". */
const isFormStep = computed(() => step.value === 'manual' || step.value === 'edit');
const isImporting = ref(false);
const isSaving = ref(false);
/** A name error from the server, such as a taken name. Typing a new name clears it. */
const serverNameError = ref('');
const scope = ref(props.data.initialScope ?? props.data.scopeOptions?.[0]?.value ?? '');
/** The Settings scope the skill is saved in. A move from the editor changes it. */
const savedScope = ref(props.data.initialScope);
const availableToAssistant = ref(props.data.availableToAssistant ?? false);
const showAssistantAvailability = computed(
	() =>
		props.data.availableToAssistant !== undefined &&
		(scope.value === 'instance' || scope.value.startsWith('project:')),
);
const assistantAvailabilityChanged = computed(
	() =>
		showAssistantAvailability.value &&
		availableToAssistant.value !== props.data.availableToAssistant,
);
const availableToMCP = ref(props.data.availableToMCP ?? false);
const showAvailableToMCP = computed(
	() =>
		props.data.availableToMCP !== undefined &&
		(scope.value === 'instance' || scope.value.startsWith('project:')),
);
const availableToMCPChanged = computed(
	() => showAvailableToMCP.value && availableToMCP.value !== props.data.availableToMCP,
);

/** The last default name the server gave. A name the user typed is never replaced. */
const serverDefaultName = ref<string | null>(null);
/** Save waits for the lookup, so a taken local default cannot fail after the modal closes. */
const defaultNameLoading = ref(false);
let latestNameRequest = 0;

async function refreshDefaultName() {
	if (!props.data.getDefaultName || props.data.skillId) return;
	const current = skill.value.name;
	if (current !== getDefaultSkillName() && current !== serverDefaultName.value) return;
	const request = ++latestNameRequest;
	const requestedScope = nameScope.value;
	defaultNameLoading.value = true;
	try {
		const name = await props.data.getDefaultName(requestedScope);
		// Only the newest answer for the scope still selected counts, and only while the
		// user has not typed a name of their own.
		if (request !== latestNameRequest || nameScope.value !== requestedScope) return;
		if (skill.value.name !== current) return;
		serverDefaultName.value = name;
		skill.value = { ...skill.value, name };
	} catch {
		// Keep the local default. The save still refuses a taken name.
	} finally {
		if (request === latestNameRequest) defaultNameLoading.value = false;
	}
}

function onAddManually() {
	recommendedSkillId.value = undefined;
	createMethod.value = 'manual';
	step.value = 'manual';
	void refreshDefaultName();
}

const showScope = computed(() => !!props.data.scopeOptions?.length && step.value !== 'preview');
const canChangeScope = computed(
	() =>
		showScope.value && !syncedFrom.value && !props.data.scopeLockedReason && !props.data.readOnly,
);
const availableTo = ref<AgentSkillAvailability>('project');
/**
 * Where the new skill goes, for its default name: the scope field in Settings, or
 * "available to" in the agent builder. `getDefaultName` gets this value.
 */
const nameScope = computed<string>(() => (showScope.value ? scope.value : availableTo.value));
// A new scope can hold other names, so a default name follows the scope.
watch(nameScope, () => {
	if (step.value === 'manual') void refreshDefaultName();
});

const librarySkills = ref<AttachableSkill[]>([]);
const libraryLoading = ref(false);
const attachedSkills = computed(() => props.data.getAttachedSkills?.() ?? []);
const attachedSkillIds = computed(() => new Set(attachedSkills.value.map(({ id }) => id)));
const attachingSkillIds = ref(new Set<string>());
const pickerItems = computed<SkillConnectionItem[]>(() =>
	librarySkills.value.map((librarySkill) => {
		const attached = attachedSkillIds.value.has(librarySkill.id);
		const attaching = attachingSkillIds.value.has(librarySkill.id);
		const similarNameReason =
			attached || attaching ? undefined : getSimilarNameReason(librarySkill.name);
		return {
			id: `skill:${librarySkill.id}`,
			kind: 'skill',
			skillId: librarySkill.id,
			title: librarySkill.name,
			description: librarySkill.description,
			category: getPickerCategory(librarySkill),
			status: 'none',
			attached: attached || attaching,
			attaching,
			disabled: similarNameReason !== undefined,
			...(similarNameReason ? { disabledReason: similarNameReason } : {}),
		};
	}),
);

const {
	showRecommendedSkills,
	showDiscovery,
	trackCardsShown: trackRecommendedSkillsShown,
	trackSkillAdded: trackRecommendedSkillAdded,
} = useRecommendedSkillsExperiment();
const skillSyncEnabled = useSkillSyncEnabled();
const catalogEnabled = computed(
	() => skillSyncEnabled.value && showDiscovery.value && getSkillCatalogTargets().length > 0,
);
const recommendedSkillId = ref<RecommendedSkillId>();
const { loadRecommendedSkill } = useRecommendedSkillLoader();
const pickerCategories = computed<ToolCategoryKey[]>(() =>
	showRecommendedSkills.value
		? ['all', 'project', 'global', 'recommended']
		: ['all', 'project', 'global'],
);
const recommendedSkillByPickerItemId = new Map(
	RECOMMENDED_SKILLS.map((recommended) => [`recommended:${recommended.id}`, recommended]),
);
const pickerItemsWithRecommended = computed<SkillConnectionItem[]>(() =>
	showRecommendedSkills.value
		? [
				...pickerItems.value,
				...RECOMMENDED_SKILLS.map((recommended) => {
					const similarNameReason = getSimilarNameReason(recommended.name);
					return {
						id: `recommended:${recommended.id}`,
						kind: 'skill' as const,
						skillId: recommended.id,
						title: recommended.name,
						description: i18n.baseText(recommended.cardTextKey),
						category: 'recommended' as const,
						status: 'none' as const,
						attached: false,
						disabled: similarNameReason !== undefined,
						...(similarNameReason ? { disabledReason: similarNameReason } : {}),
					};
				}),
			]
		: pickerItems.value,
);

const previewSkill = ref<SkillDetail | null>(null);
const previewPath = ref(SKILL_FILE);
const previewLoading = ref(false);
const previewOutsideProjectWorkflowIds = ref<string[]>([]);
const skillOutsideProjectWorkflowIds = ref<string[]>([]);
let skillOutsideProjectRequest = 0;
const previewIsAdded = computed(
	() => !!previewSkill.value && attachedSkillIds.value.has(previewSkill.value.id),
);
const showRemove = computed(() => {
	if (!props.data.onRemove) return false;
	if (step.value === 'preview') return previewIsAdded.value;
	// A hub skill is detached with "Add to <agent>" in the header menu.
	return isEditing.value && !props.data.skillRefsEnabled;
});

const footerPrimaryAction = computed<'add' | 'save' | 'useLatest' | 'viewing' | undefined>(() => {
	if (step.value === 'select') return undefined;
	if (step.value === 'preview') return previewIsAdded.value ? undefined : 'add';
	if (viewedVersion.value) return 'viewing';
	// A pinned skill shows Save skill disabled, as the design does.
	if (isPinned.value) return 'save';
	if (isOutdated.value) return props.data.onUseLatestVersion ? 'useLatest' : undefined;
	return isReadOnly.value && !savesAvailabilityOnly.value ? undefined : 'save';
});
const modalTitle = computed(() => {
	if (step.value === 'select') return i18n.baseText('agents.builder.skills.title');
	if (step.value === 'upload') return i18n.baseText('agents.builder.skills.add');
	if (step.value === 'preview') return previewSkill.value?.name ?? '';
	return viewedVersion.value?.skill.name ?? skill.value.name;
});

const skillAccess = ref<SkillDetail | null>(null);
const skillAccessLoading = ref(false);
const skillAccessFailed = ref(false);
/** A pinned skill is read-only in the builder: the agent runs that version, not the latest. */
const isPinned = computed(() => isEditing.value && !!props.data.agentVersions?.pinned);
const isOutdated = computed(() => isEditing.value && !!props.data.outdated);
/**
 * Where a synced skill comes from, for the banner and the source link. The server already
 * marks a synced skill `canEdit: false`, so it does not feed the read-only rule here.
 */
const syncedFrom = computed(() => props.data.syncedFrom ?? skillAccess.value?.syncedFrom ?? null);
const canStopSyncing = computed(
	() => !!syncedFrom.value?.canStopSyncing && !!props.data.onStopSyncing && !!props.data.skillId,
);
const syncedBannerKey = computed(() => {
	if (skillSyncEnabled.value) return 'settings.context.skills.synced.banner';
	return canStopSyncing.value
		? 'settings.context.skills.synced.bannerSyncOffCanStop'
		: 'settings.context.skills.synced.bannerSyncOff';
});

/** True while a stop runs, so a second click cannot send it again. */
const isStoppingSync = ref(false);

async function onStopSyncing() {
	if (
		!canStopSyncing.value ||
		!props.data.skillId ||
		!props.data.onStopSyncing ||
		isStoppingSync.value ||
		isSaving.value
	)
		return;
	isStoppingSync.value = true;
	try {
		await props.data.onStopSyncing(props.data.skillId);
	} finally {
		isStoppingSync.value = false;
	}
}
const isReadOnly = computed(
	() =>
		props.data.readOnly === true ||
		skillAccessLoading.value ||
		skillAccessFailed.value ||
		skillAccess.value?.canEdit === false ||
		isOutdated.value ||
		isPinned.value,
);
const cannotEdit = computed(
	() =>
		props.data.readOnly === true ||
		skillAccess.value?.canEdit === false ||
		isOutdated.value ||
		isPinned.value,
);
/** Save sends a snapshot, so the editor is locked until the answer comes back. */
const editorLocked = computed(() => isReadOnly.value || isSaving.value);
/**
 * The source holds the content of a synced skill, but availability is not content. The
 * server sends `canStopSyncing` only to a user with the edit permission on the skill.
 */
const canEditSyncedAvailability = computed(
	() => !!syncedFrom.value?.canStopSyncing && !isOutdated.value && !isPinned.value,
);
const canEditAvailability = computed(() => !cannotEdit.value || canEditSyncedAvailability.value);
const availabilityLocked = computed(
	() =>
		!canEditAvailability.value ||
		skillAccessLoading.value ||
		skillAccessFailed.value ||
		isSaving.value,
);
const savedTarget = computed<AgentSkillAvailability | undefined>(() => skillAccess.value?.scope);
const showAvailabilitySelect = computed(() => {
	if (!props.data.skillRefsEnabled || step.value === 'preview' || syncedFrom.value) return false;
	if (!isEditing.value) return true;
	return !!savedTarget.value && !cannotEdit.value;
});
const showInstanceTarget = computed(
	() => !!props.data.canCreateInstanceSkills || savedTarget.value === 'instance',
);
const AVAILABILITY_ICONS = {
	project: 'layers',
	instance: 'globe',
} as const satisfies Record<AgentSkillAvailability, string>;
const availabilityOptions = computed(() => [
	// The modal hides the page behind it, so the project option names the project.
	{
		value: 'project' as const,
		label: props.data.projectLabel ?? i18n.baseText('agents.builder.skills.availableTo.project'),
	},
	...(showInstanceTarget.value
		? [
				{
					value: 'instance' as const,
					label: i18n.baseText('agents.builder.skills.availableTo.instance'),
				},
			]
		: []),
]);
type ScopeChoice = {
	value: string;
	label: string;
	icon: IconName;
	projectIcon?: ProjectIcon | null;
};

/**
 * The scope badge in the header and the "Change scope" submenu. Settings picks from
 * `scopeOptions`, the agent builder from the "available to" targets.
 */
const scopeChoices = computed<ScopeChoice[]>(() => {
	if (showScope.value) return props.data.scopeOptions ?? [];
	return availabilityOptions.value.map((option) => ({
		...option,
		icon: AVAILABILITY_ICONS[option.value],
		projectIcon: option.value === 'project' ? builderProjectIcon.value : undefined,
	}));
});
/** The agent's project icon, so the "Change scope" menu matches the scope badge. */
const builderProjectIcon = computed(() => {
	const projectId = props.data.projectId;
	if (!projectId) return null;
	if (skillAccess.value?.projectId === projectId && skillAccess.value.projectIcon) {
		return skillAccess.value.projectIcon;
	}
	const project = [
		projectsStore.personalProject,
		projectsStore.currentProject,
		...projectsStore.myProjects,
	].find((candidate) => candidate?.id === projectId);
	return project?.icon ?? null;
});
const selectedScopeValue = computed(() => (showScope.value ? scope.value : availableTo.value));
const selectedScope = computed(() =>
	scopeChoices.value.find((choice) => choice.value === selectedScopeValue.value),
);
const selectedScopeSkill = computed(() => {
	const target = showScope.value
		? parseScope(scope.value)
		: { scope: availableTo.value, projectId: props.data.projectId };
	// The saved project's type and icon belong only to the saved scope. For another scope the
	// option gives the icon, and the badge finds the type in the project store.
	const saved = showScope.value
		? scope.value === props.data.initialScope
			? { projectType: props.data.projectType, projectIcon: props.data.projectIcon }
			: undefined
		: availableTo.value === savedTarget.value
			? skillAccess.value
			: undefined;
	return {
		scope: target.scope,
		projectId: target.scope === 'project' ? (target.projectId ?? null) : null,
		projectName: selectedScope.value?.label ?? null,
		projectType: saved?.projectType ?? null,
		projectIcon: selectedScope.value?.projectIcon ?? saved?.projectIcon ?? null,
	};
});
const mentionsAvailableToMcp = computed(() =>
	showAvailableToMCP.value
		? availableToMCP.value
		: posthog.isFeatureEnabled(MCP_SKILLS_EXTENSION_FLAG) &&
			skillAccess.value?.availableToMCP === true,
);
const mentionProjectId = computed(() => selectedScopeSkill.value.projectId ?? undefined);
const mentionProjectName = computed(() =>
	mentionProjectId.value ? (selectedScopeSkill.value.projectName ?? undefined) : undefined,
);
const showScopeBadge = computed(
	() =>
		isFormStep.value &&
		(showScope.value ||
			(!!props.data.skillRefsEnabled && (!isEditing.value || !!savedTarget.value))),
);
const scopeEditable = computed(
	() =>
		scopeChoices.value.length > 1 &&
		(showScope.value ? canChangeScope.value && !isSaving.value : showAvailabilitySelect.value),
);

/** A saved skill moves in a modal, as a workflow does. */
const moveOpen = ref(false);
/** Settings moves a saved skill between scopes, the agent builder between its targets. */
const movesInDialog = computed(
	() => isEditing.value && !!props.data.onMove && (showScope.value || showAvailabilitySelect.value),
);
const isMoving = ref(false);
/** Destinations a move from the editor failed for, with the reason, by scope value. */
const moveFailures = ref(new Map<string, string>());
watch(moveOpen, (open) => {
	if (open) moveFailures.value = new Map();
});

const savedScopeValue = computed(() => {
	if (!isEditing.value) return selectedScopeValue.value;
	return showScope.value ? savedScope.value : savedTarget.value;
});

const { workflowScopeBlockedReasons } = useSkillWorkflowScopeRule();

/** Why a scope is blocked, by scope value. */
const workflowBlockedScopes = computed(() =>
	workflowScopeBlockedReasons(
		skill.value,
		savedScopeValue.value,
		scopeChoices.value.map(({ value }) => value),
	),
);

/** The reasons the move dialog shows: the workflow rule, then failed moves. */
const moveBlockedReasons = computed(
	() => new Map([...workflowBlockedScopes.value, ...moveFailures.value]),
);

/** The same reasons, keyed by scope menu item id. */
const scopeBlockedReasons = computed(
	() =>
		new Map([...workflowBlockedScopes.value].map(([value, reason]) => [`scope:${value}`, reason])),
);

function onScopeChoice(value: string) {
	if (!scopeEditable.value) return;
	if (showScope.value) {
		scope.value = value;
		return;
	}
	if (value === 'project' || value === 'instance') availableTo.value = value;
}

/** Where a saved skill can move. The current scope is not a destination. */
const moveDestinations = computed<AgentSkillModalScopeOption[]>(() => {
	if (!movesInDialog.value) return [];
	const others = scopeChoices.value.filter(({ value }) => value !== savedScopeValue.value);
	if (showScope.value) return others;
	// The builder targets carry no move target, so the dialog cannot warn without one.
	return others.map((choice) => ({
		...choice,
		target: { projectId: choice.value === 'project' ? (props.data.projectId ?? null) : null },
	}));
});
/** The agents that use the skill, for the warning in the move dialog. */
const moveUsedBy = computed(() =>
	showScope.value ? props.data.usedBy : skillAccess.value?.usedBy,
);

/** The label of the scope the skill is in now, for the move message. */
const currentScopeLabel = computed(
	() => scopeChoices.value.find(({ value }) => value === savedScopeValue.value)?.label ?? '',
);

/** A project row shows the project's own icon or emoji, as the scope badge does. */
function scopeItemIcon(choice: ScopeChoice): IconOrEmoji {
	const projectIcon = choice.projectIcon;
	if (projectIcon?.type === 'emoji') return { type: 'emoji', value: projectIcon.value };
	if (projectIcon?.type === 'icon') {
		return { type: 'icon', value: projectIcon.value, color: projectIcon.color };
	}
	return { type: 'icon', value: choice.icon };
}

function scopeItems(testIdPrefix: string): Array<DropdownMenuItemProps<string>> {
	return scopeChoices.value
		.filter((choice) => !isEditing.value || choice.value !== selectedScopeValue.value)
		.map((choice) => ({
			id: `scope:${choice.value}`,
			label: choice.label,
			icon: scopeItemIcon(choice),
			checked: choice.value === selectedScopeValue.value,
			disabled: scopeBlockedReasons.value.has(`scope:${choice.value}`),
			testId: `${testIdPrefix}${choice.value}`,
		}));
}

/** "Add to <agent>" toggles the attachment of a hub skill to the agent it was opened from. */
const showAttachToggle = computed(
	() =>
		step.value === 'edit' &&
		isEditing.value &&
		!!props.data.skillRefsEnabled &&
		!!props.data.agentId &&
		!!props.data.onRemove,
);
const headerMenuItems = computed<Array<DropdownMenuItemProps<string>>>(() => {
	const items: Array<DropdownMenuItemProps<string>> = [];
	if (showAttachToggle.value) {
		items.push({
			id: 'attach',
			label: props.data.agentName
				? i18n.baseText('agents.builder.skills.menu.addToAgent', {
						interpolate: { agent: props.data.agentName },
					})
				: i18n.baseText('agents.builder.skills.menu.addToThisAgent'),
			icon: { type: 'icon', value: 'bot' },
			checkbox: true,
			checked: true,
			class: $style.menuItem,
			testId: 'agent-skill-menu-attach',
		});
	}
	if (showAssistantToggle.value) {
		items.push({
			id: 'assistant',
			label: i18n.baseText('settings.context.skills.assistant.toggle'),
			icon: { type: 'icon', value: 'sparkles' },
			checkbox: true,
			checked: availableToAssistant.value,
			keepOpen: true,
			disabled: availabilityLocked.value,
			class: $style.menuItem,
			testId: 'agent-skill-menu-assistant',
		});
	}
	if (showMcpToggle.value) {
		items.push({
			id: 'mcp',
			label: i18n.baseText('settings.context.skills.modal.mcp.toggle'),
			icon: { type: 'icon', value: 'mcp' },
			checkbox: true,
			checked: availableToMCP.value,
			keepOpen: true,
			disabled: availabilityLocked.value,
			class: $style.menuItem,
			testId: 'agent-skill-menu-mcp',
		});
	}
	// A synced skill changes scope through its source, so its menu has no scope item.
	if (showScopeBadge.value && !syncedFrom.value) {
		// A saved skill moves in a modal, as a workflow does. A new skill still picks its
		// scope or its availability target here.
		if (movesInDialog.value) {
			items.push({
				id: 'move',
				label: i18n.baseText('agents.builder.skills.menu.move'),
				icon: { type: 'icon', value: 'folder' },
				disabled: !scopeEditable.value || isSaving.value,
				class: $style.menuItem,
				testId: 'agent-skill-menu-move',
			});
		} else {
			items.push({
				id: 'change-scope',
				label: i18n.baseText('agents.builder.skills.menu.changeScope'),
				icon: { type: 'icon', value: 'globe' },
				disabled: !scopeEditable.value,
				class: $style.menuItem,
				testId: 'agent-skill-menu-change-scope',
				children: scopeItems('agent-skill-menu-scope-option-').map((item) => ({
					...item,
					class: $style.menuItem,
				})),
			});
		}
	}
	if (syncedFrom.value) {
		items.push({
			id: 'openInGithub',
			label: i18n.baseText('settings.context.skills.synced.openInGithub'),
			icon: { type: 'icon', value: 'external-link' },
			class: $style.menuItem,
			testId: 'agent-skill-open-in-github',
		});
		if (canStopSyncing.value) {
			items.push({
				id: 'stopSyncing',
				label: i18n.baseText('settings.context.skills.stopSyncing.action'),
				icon: { type: 'icon', value: 'unlink' },
				disabled: isSaving.value || isStoppingSync.value,
				class: $style.menuItem,
				testId: 'agent-skill-stop-syncing',
			});
		}
	}
	if (isEditing.value && (props.data.onDelete || showAttachToggle.value)) {
		items.push({
			id: 'delete',
			label: i18n.baseText('agents.builder.skills.menu.delete'),
			icon: { type: 'icon', value: 'trash-2' },
			divided: items.length > 0,
			// A skill attached to this agent is in use, so the builder cannot delete it.
			disabled: !props.data.onDelete || !!props.data.deleteDisabledReason || isSaving.value,
			class: [$style.menuItem, $style.deleteItem],
			testId: 'agent-skill-menu-delete',
		});
	}
	return items;
});

const menuSwitchTestIds: Record<string, string> = {
	attach: 'agent-skill-menu-attach-switch',
	assistant: 'skill-assistant-availability',
	mcp: 'skill-available-to-mcp',
};

function onHeaderMenuSelect(action: string) {
	if (action === 'openInGithub' && syncedFrom.value) {
		window.open(syncedFrom.value.webUrl, '_blank', 'noopener,noreferrer');
		return;
	}
	if (action === 'stopSyncing') {
		void onStopSyncing();
		return;
	}
	if (action === 'assistant' && showAssistantToggle.value && !availabilityLocked.value) {
		availableToAssistant.value = !availableToAssistant.value;
		return;
	}
	if (action === 'mcp' && showMcpToggle.value && !availabilityLocked.value) {
		availableToMCP.value = !availableToMCP.value;
		return;
	}
	if (action === 'move') {
		if (scopeEditable.value && !isSaving.value) moveOpen.value = true;
		return;
	}
	if (action.startsWith('scope:')) {
		onScopeChoice(action.slice('scope:'.length));
		return;
	}
	if (action === 'attach') {
		onRemove();
		return;
	}
	if (action === 'delete' && props.data.skillId && props.data.onDelete) {
		void props.data.onDelete(props.data.skillId);
	}
}

/** Where a changed scope or "available to" field moves the skill, with its label and users. */
const pendingMove = computed<
	{ target: SkillMoveTarget; destination: string; usage: SkillUsedBy } | undefined
>(() => {
	if (showScope.value) {
		if (!canChangeScope.value || scope.value === savedScope.value) return undefined;
		const option = props.data.scopeOptions?.find(({ value }) => value === scope.value);
		const usage = props.data.usedBy;
		return option?.target && usage
			? { target: option.target, destination: option.label, usage }
			: undefined;
	}
	const usage = skillAccess.value?.usedBy;
	if (!showAvailabilitySelect.value || !isEditing.value || !props.data.agentId || !usage) {
		return undefined;
	}
	if (availableTo.value === savedTarget.value) return undefined;
	const target: SkillMoveTarget = {
		projectId: availableTo.value === 'project' ? (props.data.projectId ?? null) : null,
	};
	const option = availabilityOptions.value.find(({ value }) => value === availableTo.value);
	return { target, destination: option?.label ?? '', usage };
});
/**
 * Why the move would take the skill from agents that use it, or an empty string.
 * The backend refuses such a move, so Save stays off while the message shows.
 */
const accessWarning = computed(() => {
	if (!pendingMove.value) return '';
	const { target, destination, usage } = pendingMove.value;
	return moveBlockedMessage(i18n, usage, target, destination, props.data.agentId);
});
const removeLabel = computed(() =>
	props.data.skillRefsEnabled
		? i18n.baseText('agents.builder.skills.detach')
		: i18n.baseText('agents.builder.skills.remove'),
);
const footerHint = computed(() => {
	const shownSkill = step.value === 'preview' ? previewSkill.value : skillAccess.value;
	if (step.value === 'edit' && isOutdated.value) {
		return isPinned.value ? '' : i18n.baseText('agents.builder.skills.hint.outdated');
	}
	if (!shownSkill || (step.value !== 'preview' && step.value !== 'edit')) return '';
	if (!shownSkill.canEdit) {
		return shownSkill.scope === 'instance'
			? i18n.baseText('agents.builder.skills.hint.readOnly.instance')
			: i18n.baseText('agents.builder.skills.hint.readOnly.project');
	}
	// Adding a skill to a server does not make it editable there, so only an agent says it.
	if (step.value !== 'preview' || previewIsAdded.value || forMcpServer) return '';
	return i18n.baseText('agents.builder.skills.hint.addToEdit');
});

const canAddReference = computed(
	() => (skill.value.references ?? []).length < AGENT_SKILL_REFERENCE_MAX_COUNT,
);
// A skill saved through this modal always has instructions (required below), so
// empty instructions on an existing ref mean its stored content is gone — the
// backend validation issue this modal opened from. Detected from the opening
// data rather than threaded validation state, so it stays correct even if this
// modal is ever opened from a surface that doesn't know about validation issues.
const openedWithMissingContent = computed(
	() => isEditing.value && !(props.data.skill?.instructions ?? '').trim(),
);

const validationErrors = computed<Partial<Record<keyof AgentSkill, string>>>(() => {
	const errors: Partial<Record<keyof AgentSkill, string>> = {};
	const name = skill.value.name.trim();
	const description = skill.value.description.trim();
	const instructions = skill.value.instructions.trim();

	if (!name) {
		errors.name = i18n.baseText('agents.builder.skills.validation.nameRequired');
	} else if (name.length > 128) {
		errors.name = i18n.baseText('agents.builder.skills.validation.nameMaxLength');
	} else if (existingNameKeys.value.has(skillNameKey(name))) {
		errors.name = i18n.baseText('agents.builder.skills.validation.nameDuplicate');
	}

	if (!description) {
		errors.description = i18n.baseText('agents.builder.skills.validation.descriptionRequired');
	} else if (description.length > AGENT_SKILL_DESCRIPTION_MAX_LENGTH) {
		errors.description = i18n.baseText('agents.builder.skills.validation.descriptionMaxLength', {
			interpolate: { max: AGENT_SKILL_DESCRIPTION_MAX_LENGTH.toLocaleString() },
		});
	}

	if (!instructions) {
		errors.instructions = i18n.baseText('agents.builder.skills.validation.instructionsRequired');
	} else if (skill.value.instructions.length > AGENT_SKILL_INSTRUCTIONS_MAX_LENGTH) {
		errors.instructions = i18n.baseText('agents.builder.skills.validation.instructionsMaxLength', {
			interpolate: { max: AGENT_SKILL_INSTRUCTIONS_MAX_LENGTH.toLocaleString() },
		});
	}

	return errors;
});

/** Files that block a save because their content is over the limit. */
const invalidReferencePaths = computed(() =>
	(skill.value.references ?? [])
		.filter(
			(reference) =>
				reference.content.length >
				(reference.isBinary
					? AGENT_SKILL_BINARY_CONTENT_MAX_LENGTH
					: AGENT_SKILL_REFERENCE_CONTENT_MAX_LENGTH),
		)
		.map((reference) => reference.path),
);
const visibleInvalidReferencePaths = computed(() =>
	submitted.value ? invalidReferencePaths.value : [],
);

/**
 * A blocked save must show why. Open the file that holds the problem: the first broken
 * reference, else SKILL.md when its fields are invalid and a reference is open.
 */
function showFirstInvalidFile() {
	const [firstInvalidReference] = invalidReferencePaths.value;
	if (firstInvalidReference) {
		selectedPath.value = firstInvalidReference;
		return;
	}
	const { references: _references, ...skillFileErrors } = validationErrors.value;
	if (Object.keys(skillFileErrors).length > 0) selectedPath.value = SKILL_FILE;
}

const visibleErrors = computed(() =>
	submitted.value || openedWithMissingContent.value ? validationErrors.value : {},
);
const visibleNameError = computed(
	() => (submitted.value ? validationErrors.value.name : undefined) ?? serverNameError.value,
);
const canSave = computed(
	() =>
		savesAvailabilityOnly.value ||
		(formIsValid.value && !validationErrors.value.name && !isReadOnly.value),
);
const hasChanges = computed(
	() =>
		!isEditing.value ||
		!isEqual(skill.value, initialSkill.value) ||
		assistantAvailabilityChanged.value ||
		availableToMCPChanged.value ||
		(showAvailabilitySelect.value && availableTo.value !== savedTarget.value) ||
		(canChangeScope.value && scope.value !== savedScope.value),
);

function getSimilarNameReason(name: string): string | undefined {
	const key = skillNameKey(name);
	const similarNames = attachedSkills.value
		.map((attachedSkill) => attachedSkill.name)
		.filter((attachedName) => skillNameKey(attachedName) === key);
	if (similarNames.length === 0) return undefined;
	return i18n.baseText('agents.builder.skills.picker.similarName', {
		interpolate: { names: [...similarNames, name].map((value) => `"${value}"`).join(', ') },
	});
}

function getPickerCategory(librarySkill: AttachableSkill): 'project' | 'global' {
	return librarySkill.scope === 'instance' ? 'global' : 'project';
}

async function loadLibrarySkills() {
	const { listSkills, agentId } = props.data;
	// The picker lists what one agent or server may attach. Settings opens the modal without either.
	if (!listSkills && !agentId) return;
	libraryLoading.value = true;
	try {
		if (listSkills) librarySkills.value = await listSkills();
		else if (agentId) {
			librarySkills.value = await listAttachableSkills(rootStore.restApiContext, agentId);
		}
	} catch (error) {
		showError(error, i18n.baseText('agents.builder.skills.picker.loadError'));
	} finally {
		libraryLoading.value = false;
	}
}

const canRefreshPicker = computed(
	() => hasPicker && modalOpen.value && step.value === 'select' && catalogEnabled.value,
);
const refreshPending = ref(false);
useEventListener(window, 'focus', () => {
	refreshPending.value = canRefreshPicker.value;
});
watch([refreshPending, libraryLoading], ([pending, loading]) => {
	if (!pending || loading) return;
	refreshPending.value = false;
	if (canRefreshPicker.value) void loadLibrarySkills();
});

function targetForPickerCategory(category: ToolCategoryKey): AgentSkillAvailability {
	return category === 'global' && props.data.canCreateInstanceSkills ? 'instance' : 'project';
}

function onPickerCreate(category: ToolCategoryKey) {
	createTelemetry.value = skillTelemetry.startAdding(pickerSource);
	availableTo.value = targetForPickerCategory(category);
	step.value = 'upload';
}

async function loadSkillAccess(skillId: string) {
	skillAccessLoading.value = true;
	try {
		skillAccess.value = await getSkillDetail(rootStore.restApiContext, skillId);
		availableTo.value = savedTarget.value ?? 'project';
	} catch (error) {
		skillAccess.value = null;
		skillAccessFailed.value = true;
		showError(error, i18n.baseText('agents.builder.skills.accessError'));
	} finally {
		skillAccessLoading.value = false;
	}
}

async function selectRecommendedSkill(id: string) {
	const recommended = RECOMMENDED_SKILLS.find((candidate) => candidate.id === id);
	if (!recommended) return;
	const loadedSkill = await loadRecommendedSkill(recommended);
	if (!loadedSkill || step.value !== 'select') return;
	createTelemetry.value = skillTelemetry.startAdding(pickerSource, {
		recommended_skill_id: recommended.id,
	});
	onSkillUploaded(loadedSkill);
	createMethod.value = 'manual';
	recommendedSkillId.value = recommended.id;
}

function onPickerItemAttach(item: ToolConnectionItem) {
	if (item.kind !== 'skill' || item.disabled || item.attached) return;
	if (item.category === 'recommended') void selectRecommendedSkill(item.skillId);
	else void attachLibrarySkill(item.skillId);
}

async function onPickerItemPreview(item: ToolConnectionItem) {
	if (item.kind !== 'skill' || item.disabled) return;
	if (item.category === 'recommended') return await selectRecommendedSkill(item.skillId);
	previewLoading.value = true;
	previewOutsideProjectWorkflowIds.value = [];
	try {
		previewSkill.value = await getSkillDetail(rootStore.restApiContext, item.skillId);
		previewPath.value = SKILL_FILE;
		step.value = 'preview';
		void loadPreviewOutsideProjectWorkflowIds(item.skillId);
	} catch (error) {
		showError(error, i18n.baseText('agents.builder.skills.picker.previewError'));
	} finally {
		previewLoading.value = false;
	}
}

async function fetchOutsideProjectWorkflowIds(skillId: string): Promise<string[]> {
	const { projectId, agentId } = props.data;
	if (
		!projectId ||
		!agentId ||
		!posthog.isVariantEnabled(
			WORKFLOWS_IN_SKILLS_EXPERIMENT.name,
			WORKFLOWS_IN_SKILLS_EXPERIMENT.variant,
		)
	) {
		return [];
	}
	try {
		const { outsideProjectWorkflowIds } = await getAgentSkillWorkflowAccess(
			rootStore.restApiContext,
			projectId,
			agentId,
			skillId,
		);
		return outsideProjectWorkflowIds;
	} catch {
		return [];
	}
}

async function loadPreviewOutsideProjectWorkflowIds(skillId: string) {
	const ids = await fetchOutsideProjectWorkflowIds(skillId);
	if (previewSkill.value?.id === skillId) previewOutsideProjectWorkflowIds.value = ids;
}

async function loadSkillOutsideProjectWorkflowIds() {
	if (!props.data.skillId) return;
	const request = ++skillOutsideProjectRequest;
	const ids = await fetchOutsideProjectWorkflowIds(props.data.skillId);
	if (request === skillOutsideProjectRequest) skillOutsideProjectWorkflowIds.value = ids;
}

async function attachLibrarySkill(skillId: string) {
	const librarySkill = librarySkills.value.find((candidate) => candidate.id === skillId);
	if (!librarySkill || !props.data.onAttach) return;
	attachingSkillIds.value = new Set([...attachingSkillIds.value, skillId]);
	try {
		await props.data.onAttach(librarySkill);
	} finally {
		const remaining = new Set(attachingSkillIds.value);
		remaining.delete(skillId);
		attachingSkillIds.value = remaining;
	}
}

/** Opens Settings > Context > Skills in a new tab, so the agent and the picker stay open. */
function onManageSkills(discover = false) {
	window.open(
		router.resolve({
			name: VIEWS.SETTINGS_CONTEXT_SKILLS,
			query: {
				...skillNavigationQuery(discover ? manageSources.discover : manageSources.manage),
				...(discover ? { view: 'discover' } : {}),
			},
		}).href,
		'_blank',
		'noopener',
	);
}

function onPreviewAdd() {
	if (!previewSkill.value) return;
	void attachLibrarySkill(previewSkill.value.id);
	step.value = 'select';
}

onMounted(() => {
	if (props.data.agentId && !isEditing.value && !hasPicker) {
		createTelemetry.value = skillTelemetry.startAdding('agent_picker');
	}
	if (startsManual) void refreshDefaultName();
	if (hasPicker) {
		void loadLibrarySkills();
		if (showRecommendedSkills.value) trackRecommendedSkillsShown(recommendedEntryPoint);
	}
	if (props.data.skillId && props.data.skillRefsEnabled) void loadSkillAccess(props.data.skillId);
	void loadSkillOutsideProjectWorkflowIds();
	if (
		isEditing.value &&
		posthog.isVariantEnabled(
			WORKFLOWS_IN_SKILLS_EXPERIMENT.name,
			WORKFLOWS_IN_SKILLS_EXPERIMENT.variant,
		)
	) {
		void refreshMentionNames();
	}
});

const showAssistantToggle = computed(
	() => showScope.value && showAssistantAvailability.value && canEditAvailability.value,
);
const showMcpToggle = computed(
	() => showScope.value && showAvailableToMCP.value && canEditAvailability.value,
);
/** A synced skill saves only its availability, as its content stays read-only. */
const savesAvailabilityOnly = computed(
	() =>
		isReadOnly.value &&
		canEditSyncedAvailability.value &&
		!skillAccessLoading.value &&
		!skillAccessFailed.value &&
		(showAssistantToggle.value || showMcpToggle.value),
);

const versionsOpen = ref(!props.inline && !!props.data.initialVersionsOpen);
const {
	versions,
	viewedVersion,
	loadVersions,
	reloadVersions,
	fetchVersion,
	openVersion,
	comparison,
	diffSections,
	diffCounts,
	comparedSkill,
	compareVersions,
} = useSkillVersions(
	() => props.data.skillId,
	() => baseVersion.value,
);

// A restore adds a version while the editor is open, so the loaded list wins over the prop.
const latestVersion = computed(() =>
	props.data.skillId ? (versions.value?.[0]?.version ?? props.data.latestVersion) : undefined,
);

/** The version the editor shows: the one a pinned agent runs, else the latest. */
const baseVersion = computed(() =>
	isPinned.value ? props.data.agentVersions?.draft : versions.value?.[0]?.version,
);

/** The warning strip of a pinned skill. Compare mode and an opened version have their own bars. */
const showPinnedBar = computed(() => isPinned.value && !viewedVersion.value && !comparison.value);
/** The Versions panel shows beside the editor once its list has loaded. Compare mode hides it. */
const showVersionsPanel = computed(
	() => isFormStep.value && versionsOpen.value && !!versions.value && !comparison.value,
);
// The list loads the first time the panel opens.
watch(
	versionsOpen,
	(open) => {
		if (open) void loadVersions();
	},
	{ immediate: true },
);
const displayedSkill = computed(() => viewedVersion.value?.skill ?? skill.value);
const displayedOutsideProjectWorkflowIds = computed(() =>
	viewedVersion.value && viewedVersion.value.version !== baseVersion.value
		? []
		: skillOutsideProjectWorkflowIds.value,
);
const viewingText = computed(() => {
	const viewed = viewedVersion.value;
	if (!viewed) return '';
	const { date, time } = convertToDisplayDate(viewed.createdAt);
	// A pinned agent can open the latest version, which is newer than the one on screen.
	const key =
		viewed.version === versions.value?.[0]?.version
			? 'agents.builder.skills.versions.viewingLatest'
			: 'agents.builder.skills.versions.viewing';
	return i18n.baseText(key, {
		interpolate: {
			version: viewed.version,
			author:
				preferenceUserName(viewed.createdBy) ||
				i18n.baseText('agents.builder.skills.versions.unknownUser'),
			date,
			time: time.slice(0, 5),
		},
	});
});
const canRestore = computed(() => !isReadOnly.value);

async function onOpenVersion(version: number) {
	selectedPath.value = SKILL_FILE;
	await openVersion(version);
}

/** Done leaves version preview for the latest version, which the user can edit. */
function leaveVersion() {
	viewedVersion.value = null;
	selectedPath.value = SKILL_FILE;
}

const versionOptions = computed(() =>
	(versions.value ?? []).map(({ version }) => ({
		value: version,
		label: i18n.baseText('agents.builder.skills.versions.number', { interpolate: { version } }),
	})),
);

/** The agent the builder opened the editor from, for the markers and "Use in <agent>". */
const timelineAgent = computed(() =>
	props.data.agentVersions && props.data.agentName
		? {
				name: props.data.agentName,
				...props.data.agentVersions,
				// A draft that follows the latest version runs the version a restore adds.
				draft: props.data.agentVersions.pinned
					? props.data.agentVersions.draft
					: (latestVersion.value ?? props.data.agentVersions.draft),
			}
		: undefined,
);
const versionsButtonLabel = computed(() => {
	const agentVersions = props.data.agentVersions;
	const key = !agentVersions
		? 'agents.builder.skills.versions.number'
		: agentVersions.pinned
			? 'agents.builder.skills.versions.usingVersion'
			: 'agents.builder.skills.versions.usingLatest';
	const version = agentVersions?.pinned ? agentVersions.draft : latestVersion.value;
	return i18n.baseText(key, { interpolate: { version: version ?? '' } });
});

async function useVersion(version: number) {
	const skillId = props.data.skillId;
	if (!skillId || !props.data.onUseVersion) return;
	// A pin reopens the editor on the saved version, so unsaved edits would be lost.
	if (isEditing.value && hasChanges.value) {
		const choice = await message.confirm(
			i18n.baseText('agents.builder.skills.versions.discardEdits.message'),
			i18n.baseText('agents.builder.skills.versions.discardEdits.title'),
			{
				type: 'warning',
				confirmButtonText: i18n.baseText('agents.builder.skills.versions.discardEdits.confirm'),
				cancelButtonText: i18n.baseText('agents.builder.skills.versions.discardEdits.cancel'),
			},
		);
		if (choice !== MODAL_CONFIRM || !modalOpen.value) return;
	}
	// The draft's own version needs no request: the list has its id, the editor its content.
	const summary = versions.value?.find((item) => item.version === version);
	const detail =
		summary && version === props.data.agentVersions?.draft && props.data.skill
			? { ...summary, skill: props.data.skill }
			: await fetchVersion(version);
	// The user may have closed the editor while the version loaded: then nothing is pinned.
	if (!detail || !modalOpen.value) return;
	props.data.onUseVersion(skillId, detail);
}

async function onCompare(a: number, b: number) {
	selectedPath.value = SKILL_FILE;
	await compareVersions(a, b);
}

/** Done leaves compare mode for the latest version, which the user can edit. */
function leaveCompare() {
	comparison.value = null;
	viewedVersion.value = null;
	selectedPath.value = SKILL_FILE;
}

/** Saves the content of an older version as the next version and keeps the editor open on it. */
async function restoreVersion(version: number) {
	if (!canRestore.value || isSaving.value) return;
	const detail =
		viewedVersion.value?.version === version ? viewedVersion.value : await fetchVersion(version);
	if (!detail) return;
	const restored = normalizeSkill({ ...detail.skill });
	if (!(await submit(restored, { restoredFrom: version }))) return;
	showSavedSkill(restored);
	selectedPath.value = SKILL_FILE;
	submitted.value = false;
	serverNameError.value = '';
	await reloadVersions();
}

function onSkillUploaded(importedSkill: AgentSkill) {
	recommendedSkillId.value = undefined;
	createMethod.value = 'upload';
	skill.value = normalizeSkill(importedSkill);
	serverNameError.value = '';
	selectedPath.value = SKILL_FILE;
	submitted.value = false;
	step.value = 'edit';
}

function onBack() {
	if (step.value === 'upload' || step.value === 'preview') {
		step.value = 'select';
		return;
	}
	skill.value = { name: getDefaultSkillName(), description: '', instructions: '' };
	serverNameError.value = '';
	selectedPath.value = SKILL_FILE;
	submitted.value = false;
	formIsValid.value = false;
	step.value = 'upload';
}

function onSkillUpdate(updates: Partial<AgentSkill>) {
	if (isReadOnly.value) return;
	if (updates.name !== undefined && updates.name !== skill.value.name) serverNameError.value = '';
	skill.value = normalizeSkill({ ...skill.value, ...updates });
	if (
		selectedPath.value !== SKILL_FILE &&
		!skill.value.references?.some((reference) => reference.path === selectedPath.value)
	) {
		selectedPath.value = SKILL_FILE;
	}
}

function appendOnNewLine(text: string, mention: SkillWorkflowMention) {
	const trimmed = text.trimEnd();
	return `${trimmed}${trimmed ? '\n\n' : ''}${formatSkillWorkflowMention(mention)}`;
}

function onAddWorkflow(mention: SkillWorkflowMention) {
	const references = skill.value.references ?? [];
	const openReference = references.find(({ path }) => path === selectedPath.value);
	if (openReference && !openReference.isBinary && /\.(md|markdown)$/i.test(openReference.path)) {
		onSkillUpdate({
			references: references.map((reference) =>
				reference === openReference
					? { ...reference, content: appendOnNewLine(reference.content, mention) }
					: reference,
			),
		});
		return;
	}
	onSkillUpdate({ instructions: appendOnNewLine(skill.value.instructions, mention) });
	selectedPath.value = SKILL_FILE;
}

function normalizeSkill(skill: AgentSkill): AgentSkill {
	return normalizeAgentSkillForSave(skill);
}

function onAddReference() {
	if (!canAddReference.value) return;

	const path = nextReferencePath(skill.value.references ?? []);
	skill.value = {
		...skill.value,
		references: [...(skill.value.references ?? []), { path, content: '' }],
	};
	selectedPath.value = path;
}

function onRemoveReference(path: string) {
	skill.value = {
		...skill.value,
		references: (skill.value.references ?? []).filter((reference) => reference.path !== path),
	};
	if (selectedPath.value === path) {
		selectedPath.value = SKILL_FILE;
	}
}

function nextReferencePath(references: NonNullable<AgentSkill['references']>): string {
	const existingPaths = new Set(references.map((reference) => reference.path));
	let index = 1;
	let path = 'references/reference.md';
	while (existingPaths.has(path)) {
		index += 1;
		path = `references/reference-${index}.md`;
	}
	return path;
}

function onValidUpdate(valid: boolean) {
	formIsValid.value = valid;
}

function onImportSkill(payload: {
	source: 'skill_file' | 'folder';
	status: 'success' | 'error';
	referenceCount?: number;
	error?: string;
}) {
	// The import event belongs to the agent builder. Settings has no agent to name.
	if (!props.data.agentId) return;
	agentTelemetry.trackImportedSkill({
		agentId: props.data.agentId,
		...payload,
	});
}

function closeModal() {
	uiStore.closeModal(props.modalName);
}

async function onSave() {
	if (defaultNameLoading.value || isSaving.value || accessWarning.value) return;
	submitted.value = true;
	if (!canSave.value) {
		showFirstInvalidFile();
		return;
	}

	const payload = normalizeSkill({
		name: skill.value.name.trim(),
		description: skill.value.description.trim(),
		instructions: skill.value.instructions,
		...(skill.value.references ? { references: skill.value.references } : {}),
	});

	const targetChanged = !isEditing.value || availableTo.value !== savedTarget.value;
	const saved = await submit(payload, {
		...(showAvailabilitySelect.value && targetChanged ? { availableTo: availableTo.value } : {}),
		...(canChangeScope.value ? { scope: scope.value } : {}),
		...(assistantAvailabilityChanged.value
			? { availableToAssistant: availableToAssistant.value }
			: {}),
		...(availableToMCPChanged.value ? { availableToMCP: availableToMCP.value } : {}),
		...(isEditing.value ? {} : { method: createMethod.value }),
		...(!isEditing.value && createTelemetry.value ? { telemetry: createTelemetry.value } : {}),
	});
	if (saved) {
		if (recommendedSkillId.value) {
			trackRecommendedSkillAdded(recommendedSkillId.value, saved.skillId, recommendedEntryPoint);
		}
		if (props.inline) showSavedSkill(payload);
		else closeModal();
	}
}

/**
 * A move from the header menu saves the skill in its destination scope, as a workflow move
 * does. The move dialog closed, so a refused save reports on the skill modal.
 */
/**
 * Moves the saved skill without a save of its content, so empty or invalid fields do not
 * block it. The editor stays open with the user's unsaved edits.
 */
async function onMoveConfirm(destination: string) {
	if (!props.data.onMove || isMoving.value) return;
	isMoving.value = true;
	let result: AgentSkillMoveResult;
	try {
		result = await props.data.onMove(destination);
	} catch {
		// The caller reports its own errors.
		result = { moved: false };
	} finally {
		isMoving.value = false;
	}
	if (!result.moved) {
		if (result.reason) {
			moveFailures.value = new Map(moveFailures.value).set(destination, result.reason);
		}
		return;
	}
	moveOpen.value = false;
	if (showScope.value) {
		savedScope.value = destination;
		scope.value = destination;
	} else if (props.data.skillId) {
		// The detail gives the new target, its project icon and the agents that use the skill.
		await loadSkillAccess(props.data.skillId);
	}
	showMessage({
		title: i18n.baseText('settings.context.skills.moveSkill.success'),
		type: 'success',
	});
}

/**
 * Hands the skill to the caller. A refused save keeps the modal open with the user's edits.
 * A save gives the created skill ID when the caller returns it.
 */
async function submit(
	payload: AgentSkill,
	extras: Omit<Parameters<AgentSkillModalData['onConfirm']>[0], 'id' | 'skill'>,
): Promise<{ skillId?: string } | false> {
	isSaving.value = true;
	let result: AgentSkillConfirmResult;
	try {
		result = await props.data.onConfirm({ id: props.data.skillId, skill: payload, ...extras });
	} catch {
		// The caller reports its own errors. Keep the modal open with the user's edits.
		return false;
	} finally {
		isSaving.value = false;
	}
	if (result?.saved === false) {
		if (result.nameError) {
			serverNameError.value = result.nameError;
			await focusName();
		}
		return false;
	}
	return result?.saved ? { skillId: result.skillId } : {};
}

const nameField = useTemplateRef<HTMLElement>('nameField');

async function focusName() {
	await nextTick();
	nameField.value?.querySelector('input')?.focus();
}

// A new skill gets its name first, so the name takes the focus when it can be edited.
watch(step, async (next) => {
	if ((next === 'manual' || next === 'edit') && !isEditing.value && !isReadOnly.value) {
		await focusName();
	}
});

function onUseLatestVersion() {
	if (!props.data.skillId) return;
	props.data.onUseLatestVersion?.(props.data.skillId);
}

/** Shows a saved skill in place of the editor content, as the state to compare edits with. */
function showSavedSkill(saved: AgentSkill) {
	initialSkill.value = toFormSkill(saved);
	skill.value = cloneDeep(initialSkill.value);
	viewedVersion.value = null;
	comparison.value = null;
	if (!(saved.references ?? []).some((file) => file.path === selectedPath.value)) {
		selectedPath.value = SKILL_FILE;
	}
	void loadSkillOutsideProjectWorkflowIds();
}

// After a version change the builder sends the saved skill to the open editor. Show it in place,
// so the editor does not close and open again.
watch(
	() => props.data.skill,
	(next) => {
		if (!next || !isEditing.value) return;
		showSavedSkill(next);
		if (!props.inline && props.data.initialVersionsOpen) versionsOpen.value = true;
	},
);

function onRemove() {
	if (step.value === 'preview') {
		if (previewSkill.value) props.data.onRemove?.(previewSkill.value.id);
		step.value = 'select';
		return;
	}
	if (!props.data.skillId) return;
	props.data.onRemove?.(props.data.skillId);
	closeModal();
}
</script>

<template>
	<component
		:is="inline ? AgentSkillInlineShell : AgentModalMultiStep"
		:open="modalOpen"
		:step="step"
		:title="modalTitle"
		:show-back="
			(step === 'manual' && !startsManual) || step === 'preview' || (step === 'upload' && hasPicker)
		"
		:show-footer="
			!comparison &&
			(step === 'select' || step === 'manual' || step === 'edit' || step === 'preview')
		"
		:show-cancel="step !== 'select' && !viewedVersion"
		:cancel-label="isFormStep ? i18n.baseText('generic.close') : undefined"
		:header-divider="isFormStep"
		:header-divider-tone="showPinnedBar ? 'warning' : 'default'"
		:body-flush="isFormStep"
		:fixed-size="isFormStep"
		:busy="isImporting || previewLoading || isSaving"
		size="fit"
		data-testid="agent-skill-modal"
		@update:open="!$event && closeModal()"
		@back="onBack"
	>
		<template v-if="showScopeBadge && selectedScope" #titlePrefix>
			<N8nTooltip
				:disabled="scopeEditable || !data.scopeLockedReason"
				:content="data.scopeLockedReason"
				placement="bottom"
			>
				<SkillScopeBadge
					:skill="selectedScopeSkill"
					:label="selectedScope.label"
					data-testid="agent-skill-scope-badge"
				/>
			</N8nTooltip>
		</template>
		<template v-if="isFormStep && headerMenuItems.length > 0" #titleSuffix>
			<N8nDropdownMenu
				:items="headerMenuItems"
				placement="bottom-start"
				:teleported="false"
				@select="onHeaderMenuSelect"
			>
				<template #trigger>
					<N8nIconButton
						variant="ghost"
						size="small"
						icon="ellipsis"
						:aria-label="i18n.baseText('generic.more')"
						data-testid="agent-skill-header-menu"
					/>
				</template>
				<template #item-label="{ item, ui }">
					<span v-if="item.checkbox" :class="[ui.class, $style.menuSwitchRow]">
						<span>
							{{ item.label }}
							<N8nTooltip
								v-if="item.id === 'mcp'"
								:content="i18n.baseText('settings.context.skills.modal.mcp.tooltip')"
							>
								<N8nIcon
									icon="circle-help"
									size="small"
									data-testid="skill-available-to-mcp-help"
								/>
							</N8nTooltip>
						</span>
					</span>
					<N8nTooltip
						v-else-if="item.id === 'delete' && data.deleteDisabledReason"
						:content="data.deleteDisabledReason"
						placement="right"
					>
						<span :class="ui.class" data-testid="agent-skill-menu-delete-reason">{{
							item.label
						}}</span>
					</N8nTooltip>
					<N8nTooltip
						v-else-if="scopeBlockedReasons.has(item.id)"
						:content="scopeBlockedReasons.get(item.id)"
						placement="right"
					>
						<span :class="ui.class" :data-testid="`${item.testId}-blocked-reason`">{{
							item.label
						}}</span>
					</N8nTooltip>
					<span v-else :class="ui.class">{{ item.label }}</span>
				</template>
				<template #item-trailing="{ item }">
					<!-- The menu item exposes the state. The switch is only a visual indicator. -->
					<N8nSwitch
						v-if="item.checkbox"
						:model-value="item.checked"
						:disabled="item.disabled"
						:class="$style.menuSwitch"
						tabindex="-1"
						aria-hidden="true"
						:data-testid="menuSwitchTestIds[item.id]"
					/>
				</template>
			</N8nDropdownMenu>
		</template>
		<template v-if="isFormStep && latestVersion" #headerActions>
			<N8nButton
				v-if="latestVersion"
				variant="ghost"
				size="small"
				:class="versionsOpen && $style.versionsButtonActive"
				:aria-pressed="versionsOpen"
				:aria-label="i18n.baseText('agents.builder.skills.versions.toggle')"
				data-testid="agent-skill-versions-button"
				@click="versionsOpen = !versionsOpen"
			>
				<template #icon><N8nIcon icon="history" :size="16" /></template>
				{{ versionsButtonLabel }}
			</N8nButton>
		</template>
		<div v-if="hasPicker" v-show="step === 'select'" :class="$style.picker">
			<ToolsConnectionModal
				:open="modalOpen && step === 'select'"
				:items="pickerItemsWithRecommended"
				:categories="pickerCategories"
				:category-labels="data.projectLabel ? { project: data.projectLabel } : undefined"
				:detail-item="null"
				:search-placeholder="i18n.baseText('agents.builder.skills.picker.search.placeholder')"
				:empty-message="
					libraryLoading
						? i18n.baseText('agents.builder.skills.picker.loading')
						: i18n.baseText('agents.builder.skills.picker.empty')
				"
				:no-results-message="i18n.baseText('agents.builder.skills.picker.noResults')"
				:create-action="{
					label: i18n.baseText('agents.builder.skills.picker.create'),
					description: i18n.baseText(
						forMcpServer
							? 'agents.builder.skills.picker.create.description.mcpServer'
							: 'agents.builder.skills.picker.create.description',
					),
					testId: 'agent-skill-picker-create',
				}"
				:connect-label="
					(item) =>
						i18n.baseText(
							item.category === 'recommended'
								? 'experiments.recommendedSkills.use'
								: 'agents.builder.skills.picker.add',
						)
				"
				:connect-aria-label="
					(item) =>
						i18n.baseText(
							item.category === 'recommended'
								? 'experiments.recommendedSkills.useAriaLabel'
								: forMcpServer
									? 'agents.builder.skills.picker.addAriaLabel.mcpServer'
									: 'agents.builder.skills.picker.addAriaLabel',
							{ interpolate: { name: item.title } },
						)
				"
				embedded
				show-connect-actions
				hide-empty-categories
				iconless-rows
				persistent-scrollbar
				data-testid="agent-skill-picker"
				@connect="onPickerItemAttach"
				@open-detail="onPickerItemPreview"
				@create="onPickerCreate"
			>
				<template #row-footer="{ item }">
					<RecommendedSkillSource
						:skill="recommendedSkillByPickerItemId.get(item.id)"
						:class="$style.recommendedSkillSource"
					/>
				</template>
			</ToolsConnectionModal>
		</div>
		<div
			v-if="step === 'preview' && previewSkill"
			:class="$style.content"
			data-testid="agent-skill-preview"
		>
			<AgentSkillFileNav
				:skill="previewSkill.skill"
				:selected-path="previewPath"
				:outside-project-workflow-ids="previewOutsideProjectWorkflowIds"
				:agent-context="!!props.data.agentId"
				read-only
				@select="previewPath = $event"
			/>
			<AgentSkillViewer
				:skill="previewSkill.skill"
				:selected-path="previewPath"
				read-only
				@select:path="previewPath = $event"
			/>
		</div>
		<template v-else-if="step !== 'select'">
			<div
				v-if="syncedFrom && step === 'edit'"
				:class="$style.syncedBar"
				data-testid="agent-skill-synced-banner"
			>
				<N8nText size="small" :class="$style.syncedInfo">
					<N8nIcon icon="git-branch" :size="14" />
					<I18nT :keypath="syncedBannerKey" scope="global" tag="span">
						<template #repo>
							<a
								:href="syncedFrom.webUrl"
								target="_blank"
								rel="noopener noreferrer"
								:class="$style.sourceLink"
								data-testid="agent-skill-source-link"
								>{{ sourceLineOf(syncedFrom) }}</a
							>
						</template>
					</I18nT>
				</N8nText>
			</div>
			<N8nCallout
				v-else-if="data.readOnly"
				theme="info"
				:class="[$style.callout, isFormStep && $style.calloutInset]"
				data-testid="agent-skill-read-only-callout"
			>
				{{ i18n.baseText('settings.context.skills.readOnly') }}
			</N8nCallout>
			<N8nCallout
				v-if="openedWithMissingContent && !isReadOnly"
				theme="warning"
				:class="[$style.callout, isFormStep && $style.calloutInset]"
				data-testid="agent-skill-missing-content-callout"
			>
				{{ i18n.baseText('agents.builder.skills.missingContent.callout' as BaseTextKey) }}
			</N8nCallout>
			<N8nCallout
				v-if="accessWarning"
				theme="danger"
				:class="[$style.callout, isFormStep && $style.calloutInset]"
				data-testid="agent-skill-access-warning"
			>
				{{ accessWarning }}
			</N8nCallout>
			<div v-if="comparison" :class="$style.compareBar" data-testid="agent-skill-compare-bar">
				<N8nIcon icon="file-diff" :size="14" />
				<N8nText size="small">
					{{ i18n.baseText('agents.builder.skills.versions.compare.from') }}
				</N8nText>
				<N8nSelect
					:model-value="comparison.from"
					size="small"
					:teleported="false"
					:class="$style.compareSelect"
					data-testid="agent-skill-compare-from"
					@update:model-value="onCompare(Number($event), comparison.to)"
				>
					<N8nOption
						v-for="option in versionOptions"
						:key="option.value"
						:value="option.value"
						:label="option.label"
					/>
				</N8nSelect>
				<N8nText size="small">
					{{ i18n.baseText('agents.builder.skills.versions.compare.to') }}
				</N8nText>
				<N8nSelect
					:model-value="comparison.to"
					size="small"
					:teleported="false"
					:class="$style.compareSelect"
					data-testid="agent-skill-compare-to"
					@update:model-value="onCompare(comparison.from, Number($event))"
				>
					<N8nOption
						v-for="option in versionOptions"
						:key="option.value"
						:value="option.value"
						:label="option.label"
					/>
				</N8nSelect>
				<N8nButton
					variant="outline"
					size="small"
					:class="$style.compareDone"
					data-testid="agent-skill-compare-done"
					@click="leaveCompare"
				>
					{{ i18n.baseText('agents.builder.skills.versions.done') }}
				</N8nButton>
			</div>
			<div
				v-else-if="showPinnedBar && data.agentVersions"
				:class="$style.pinnedBar"
				data-testid="agent-skill-pinned-bar"
			>
				<N8nIcon icon="pin" :size="14" :class="$style.pinnedIcon" />
				<N8nText size="small" :class="$style.pinnedText">
					{{
						i18n.baseText('agents.builder.skills.versions.pinned', {
							interpolate: { agent: data.agentName ?? '', version: data.agentVersions.draft },
						})
					}}
				</N8nText>
				<!-- With the panel open, its Use latest switch does the same. -->
				<N8nButton
					v-if="data.onUseLatestVersion && !versionsOpen"
					variant="outline"
					size="small"
					:class="$style.barAction"
					data-testid="agent-skill-pinned-use-latest"
					@click="onUseLatestVersion"
				>
					{{ i18n.baseText('agents.builder.skills.versions.useLatest') }}
				</N8nButton>
			</div>
			<div
				v-else-if="viewedVersion"
				:class="$style.viewingBar"
				data-testid="agent-skill-viewing-version"
			>
				<N8nIcon icon="history" :size="14" />
				<N8nText size="small">{{ viewingText }}</N8nText>
			</div>
			<div
				:class="[$style.content, isFormStep && $style.contentFlush, inline && $style.inlineContent]"
			>
				<AgentSkillUpload
					v-if="step === 'upload'"
					v-model:busy="isImporting"
					@uploaded="onSkillUploaded"
					@add-manually="onAddManually"
					@import:skill="onImportSkill"
				/>
				<template v-else-if="comparison && comparedSkill">
					<AgentSkillFileNav
						:class="$style.fileColumn"
						:skill="comparedSkill"
						:selected-path="selectedPath"
						:change-counts="diffCounts"
						:available-to-mcp="mentionsAvailableToMcp"
						:agent-context="!!props.data.agentId"
						read-only
						@select="selectedPath = $event"
					/>
					<SkillVersionDiff
						:class="$style.formColumn"
						:sections="diffSections"
						:selected-path="selectedPath"
					/>
				</template>
				<template v-else>
					<AgentSkillFileNav
						:class="isFormStep && $style.fileColumn"
						:skill="displayedSkill"
						:selected-path="selectedPath"
						:add-reference-disabled="!canAddReference"
						:read-only="editorLocked || !!viewedVersion"
						:invalid-paths="visibleInvalidReferencePaths"
						:mention-project-id="mentionProjectId"
						:mention-project-name="mentionProjectName"
						:available-to-mcp="mentionsAvailableToMcp"
						:agent-context="!!props.data.agentId"
						:outside-project-workflow-ids="displayedOutsideProjectWorkflowIds"
						@add-workflow="onAddWorkflow"
						@add-reference="onAddReference"
						@remove-reference="onRemoveReference"
						@select="selectedPath = $event"
					/>
					<AgentSkillViewer
						:key="viewedVersion?.version ?? 'latest'"
						:class="isFormStep && $style.formColumn"
						:skill="displayedSkill"
						:selected-path="selectedPath"
						:disabled="editorLocked"
						:read-only="cannotEdit || skillAccessFailed || !!viewedVersion"
						:errors="visibleErrors"
						:show-validation-warnings="submitted || openedWithMissingContent"
						:mention-project-id="mentionProjectId"
						:mention-project-name="mentionProjectName"
						@select:path="selectedPath = $event"
						@update:skill="onSkillUpdate"
						@update:valid="onValidUpdate"
					>
						<template #fields-start>
							<div ref="nameField">
								<N8nFormInput
									:model-value="skill.name"
									:label="i18n.baseText('agents.builder.skills.name.label')"
									name="skill-name"
									required
									label-size="small"
									:maxlength="128"
									:placeholder="i18n.baseText('agents.builder.skills.name.placeholder')"
									:disabled="editorLocked"
									data-testid="agent-skill-name-input"
									@update:model-value="onSkillUpdate({ name: String($event ?? '') })"
								/>
								<N8nText
									v-if="visibleNameError"
									size="small"
									color="danger"
									data-testid="agent-skill-name-error"
								>
									{{ visibleNameError }}
								</N8nText>
							</div>
						</template>
					</AgentSkillViewer>
				</template>
			</div>
		</template>

		<template v-if="showVersionsPanel && versions" #sidePanel>
			<SkillVersionTimeline
				:versions="versions"
				:shown-version="viewedVersion?.version ?? baseVersion"
				:can-restore="canRestore"
				@open="onOpenVersion"
				@restore="restoreVersion"
				@compare="
					onCompare($event, viewedVersion?.version ?? baseVersion ?? versionOptions[0].value)
				"
				:agent="timelineAgent"
				@use="useVersion"
				@use-latest="onUseLatestVersion"
			/>
		</template>

		<template v-if="showRemove" #footerLeft>
			<N8nButton variant="ghost" data-testid="agent-skill-remove" @click="onRemove">
				<template #icon
					><N8nIcon :icon="data.skillRefsEnabled ? 'unlink' : 'trash-2'" :size="16"
				/></template>
				{{ removeLabel }}
			</N8nButton>
		</template>
		<template v-else-if="step === 'select'" #footerLeft>
			<N8nButton
				v-if="catalogEnabled"
				variant="ghost"
				icon="search"
				data-testid="agent-skill-picker-discover"
				@click="onManageSkills(true)"
				>{{ i18n.baseText('settings.context.skills.catalog.discoverSkills') }}</N8nButton
			>
			<N8nButton variant="ghost" data-testid="agent-skill-picker-manage" @click="onManageSkills()">
				<template #icon><N8nIcon icon="settings" :size="16" /></template>
				{{ i18n.baseText('agents.builder.skills.picker.manage') }}
			</N8nButton>
		</template>
		<template v-if="footerHint" #footerBeforeCancel>
			<N8nText
				size="small"
				color="text-light"
				:class="$style.footerHint"
				data-testid="agent-skill-footer-hint"
			>
				{{ footerHint }}
			</N8nText>
		</template>
		<template v-if="footerPrimaryAction" #footerActions>
			<N8nButton
				v-if="footerPrimaryAction === 'add'"
				variant="solid"
				data-testid="agent-skill-preview-add"
				@click="onPreviewAdd"
			>
				{{ i18n.baseText('agents.builder.skills.picker.add') }}
			</N8nButton>
			<template v-else-if="footerPrimaryAction === 'viewing' && viewedVersion">
				<N8nButton variant="outline" data-testid="agent-skill-version-done" @click="leaveVersion">
					{{ i18n.baseText('agents.builder.skills.versions.done') }}
				</N8nButton>
				<N8nButton
					v-if="timelineAgent && viewedVersion.version !== timelineAgent.draft"
					variant="outline"
					data-testid="agent-skill-version-use"
					@click="useVersion(viewedVersion.version)"
				>
					{{
						i18n.baseText('agents.builder.skills.versions.useVersionIn', {
							interpolate: { version: viewedVersion.version, agent: timelineAgent.name },
						})
					}}
				</N8nButton>
				<!-- The latest version needs no restore: saving it again makes no new version. -->
				<N8nButton
					v-if="canRestore && viewedVersion.version !== versions?.[0]?.version"
					variant="solid"
					:loading="isSaving"
					data-testid="agent-skill-version-restore"
					@click="restoreVersion(viewedVersion.version)"
				>
					{{ i18n.baseText('agents.builder.skills.versions.restore') }}
				</N8nButton>
			</template>
			<N8nButton
				v-else-if="footerPrimaryAction === 'useLatest'"
				variant="solid"
				data-testid="agent-skill-use-latest"
				@click="onUseLatestVersion"
			>
				{{ i18n.baseText('agents.builder.skills.useLatest') }}
			</N8nButton>
			<N8nButton
				v-else
				variant="solid"
				:disabled="!hasChanges || defaultNameLoading || !!accessWarning || isPinned"
				:loading="isSaving"
				data-testid="agent-skill-create-save"
				@click="onSave"
			>
				{{ i18n.baseText('agents.builder.skills.save') }}
			</N8nButton>
		</template>
		<SkillMoveDialog
			v-if="movesInDialog"
			v-model:open="moveOpen"
			:stacked="!inline"
			:name="skill.name"
			:current-scope="currentScopeLabel"
			:scope-options="moveDestinations"
			:used-by="moveUsedBy"
			:keep-agent-id="data.agentId"
			:blocked-reasons="moveBlockedReasons"
			:moving="isMoving"
			@confirm="onMoveConfirm"
		/>
	</component>
</template>

<style module>
.content {
	/* The Design System has no width preset between 2xlarge and full. */
	width: min(52rem, calc(100dvw - var(--spacing--lg) * 3));
	display: flex;
	gap: var(--spacing--lg);
}

.picker {
	width: min(calc(52rem - var(--spacing--lg) * 2), calc(100dvw - var(--spacing--lg) * 5));
	height: 100%;
}

.callout {
	margin-bottom: var(--spacing--md);
}

/* Keep normal menu icons neutral. Mark the modal's Delete label and icon in red. */
.menuItem :global(svg) {
	color: var(--color--text--tint-1);
}

.deleteItem:not([data-disabled]) {
	color: var(--text-color--danger);

	:global(svg) {
		color: var(--icon-color--danger) !important;
	}
}

.menuSwitchRow {
	display: flex;
	width: 100%;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--lg);
}

.menuSwitch {
	pointer-events: none;
	flex-shrink: 0;
	margin-left: auto;
}

/* A pinned skill: a warning strip over the file list and the form, as the design does. */
.pinnedBar {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--2xs) var(--spacing--lg);
	min-height: var(--spacing--xl);
	border-bottom: var(--border-width) var(--border-style) var(--callout--border-color--warning);
	background-color: var(--callout--color--background--warning);
}

.pinnedIcon {
	flex-shrink: 0;
	color: var(--callout--icon-color--warning);
}

.pinnedText {
	color: var(--callout--color--text--warning);
}

.barAction {
	margin-left: auto;
}

/* A full-width strip under the header, as the body of the form steps is flush. */
.viewingBar {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs) var(--spacing--lg);
	border-bottom: var(--border);
	background-color: var(--color--background--light-2);
	color: var(--color--text--shade-1);
}

.compareBar,
.syncedBar {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--2xs) var(--spacing--lg);
	border-bottom: var(--border);
	background-color: var(--color--background--light-2);
}

.syncedBar {
	flex-wrap: wrap;
}

.syncedInfo {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	flex: 1;
	min-width: 0;
}

.sourceLink {
	color: var(--color--text--shade-1);
	text-decoration: underline;
	overflow-wrap: anywhere;
}

.compareSelect {
	width: calc(var(--spacing--3xl) + var(--spacing--xs));
}

.compareDone {
	margin-left: auto;
}

.versionsButtonActive {
	background-color: var(--background--active);
}

/* The form steps have a flush body, so their callouts keep the body inset themselves. */
.calloutInset {
	margin: var(--spacing--md) var(--spacing--lg) 0;
}

/* The file list runs to the edges of the modal and each column keeps its own inset. The modal has
   a fixed size on these steps, so the columns fill it, beside the Versions panel or not. */
.contentFlush {
	gap: 0;
	align-items: stretch;
	width: auto;
	flex: 1;
}

/* Nested, so it wins over the file list's own background. */
.contentFlush .fileColumn {
	background-color: var(--background--subtle);
}

.formColumn {
	flex: 1;
	padding: var(--spacing--md) var(--spacing--lg);
}

.footerHint {
	text-align: right;
}

@container skill-editor (max-width: 480px) {
	.inlineContent {
		flex-direction: column;
	}

	.inlineContent .fileColumn {
		width: 100%;
		border-right: none;
		border-bottom: var(--border);
	}
}

.recommendedSkillSource {
	padding-top: var(--spacing--5xs);
}

@media (max-width: 480px) {
	.content {
		flex-direction: column;
	}

	.syncedInfo {
		flex-basis: 100%;
	}
}
</style>
