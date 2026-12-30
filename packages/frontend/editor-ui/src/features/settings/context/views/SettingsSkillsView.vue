<script lang="ts" setup>
import {
	defineAsyncComponent,
	computed,
	h,
	nextTick,
	onBeforeUnmount,
	onMounted,
	ref,
	useCssModule,
	useTemplateRef,
	watch,
	type VNode,
} from 'vue';
import { useUsersStore } from '@n8n/stores/users.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRoute, useRouter } from 'vue-router';
import { useDebounceFn, useLocalStorage, whenever } from '@vueuse/core';
import { saveAs } from 'file-saver';
import { validate as validateUuid } from 'uuid';
import {
	MCP_SKILLS_EXTENSION_FLAG,
	SKILLS_SORT_OPTIONS,
	skillScopeSchema,
	skillSourceDeleteBlockSchema,
	type AgentSkill,
	type SkillCreateMethod,
	type SkillAgentOption,
	type SkillDetail,
	type SkillListItem,
	type SkillSourceListItem,
	type SkillTelemetryContext,
	type SkillUserDto,
	type SkillCatalogEntry,
} from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { mcpServerUsageNotice } from '@/app/utils/mcpServerUsageNotice';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { ResponseError } from '@n8n/rest-api-client';
import { isRecord } from '@n8n/utils/is-record';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import {
	N8nActionDropdown,
	N8nAlertDialog,
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nCombobox,
	N8nEnterpriseReadinessBadge,
	N8nIcon,
	N8nInput,
	N8nInputLabel,
	N8nPopover,
	N8nSettingsLayout,
	N8nSelect2,
	N8nSettingsPageHeader,
	N8nSwitch,
	N8nText,
	N8nTabs,
	N8nTooltip,
} from '@n8n/design-system';
import type { ActionDropdownItem } from '@n8n/design-system';
import type { TableOptions } from '@n8n/design-system/legacy';

import ResourceFiltersDropdown from '@/app/components/forms/ResourceFiltersDropdown.vue';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useMessage } from '@/app/composables/useMessage';
import { DEBOUNCE_TIME, MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { usePostHog } from '@/app/stores/posthog.store';
import { useUIStore } from '@/app/stores/ui.store';
import RecommendedSkillCards from '@/experiments/recommendedSkills/components/RecommendedSkillCards.vue';
import RecommendedSkillsDialog from '@/experiments/recommendedSkills/components/RecommendedSkillsDialog.vue';
import type { RecommendedSkillSelection } from '@/experiments/recommendedSkills/recommendedSkills';
import {
	type RecommendedSkillsEntryPoint,
	useRecommendedSkillsExperiment,
} from '@/experiments/recommendedSkills/useRecommendedSkillsExperiment';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import {
	AgentSkillImportError,
	type ImportedSkill,
	useAgentSkillImport,
} from '@/features/agents/composables/useAgentSkillImport';
import { AGENT_SKILL_MODAL_KEY } from '@/features/agents/constants';
import { isSkillNameTakenError } from '@/features/agents/utils/agentSkill';
import { exportAgentSkill } from '@/features/agents/utils/agentSkillExport';
import { useSkillWorkflowScopeRule } from '@/features/agents/composables/useSkillWorkflowScopeRule';
import type {
	AgentSkillConfirmFailure,
	AgentSkillModalData,
	AgentSkillModalScopeOption,
} from '@/features/agents/components/AgentSkillModal.vue';

import SkillMoveDialog from '../components/SkillMoveDialog.vue';
import SkillSourceMoveDialog from '../components/SkillSourceMoveDialog.vue';
import SkillSourceUpdatesDialog from '../components/SkillSourceUpdatesDialog.vue';
import SkillSourceConnectDialog, {
	type SkillSourceConnected,
	type SkillSourcePreset,
} from '../components/SkillSourceConnectDialog.vue';
import SkillsTable from '../components/SkillsTable.vue';
import SkillSourceDeleteDialog from '../components/SkillSourceDeleteDialog.vue';
import SkillSourceCredentialDialog from '../components/SkillSourceCredentialDialog.vue';
import SkillZipImportDialog from '@/features/settings/context/components/SkillZipImportDialog.vue';
import { useSkillsDiscoverExperiment } from '@/experiments/skillsDiscover/useSkillsDiscoverExperiment';
import {
	CONTEXT_DEFAULT_SORT_BY,
	PREFERENCES_PAGE_SIZES,
	SKILLS_DEFAULT_PAGE_SIZE,
} from '../context.constants';
import {
	canWriteInstanceSkillScope,
	canWriteProjectSkillScope,
	keepSortOnClear,
	preferenceUserName,
	toSortOption,
} from '../context.utils';
import type { SkillListQuery } from '../skills.api';
import { useSkillsStore } from '../skills.store';
import { useSkillTelemetry } from '@/features/settings/context/skills.telemetry';
import { sourceLineOf } from '../skillSourceReview.utils';
import {
	PROJECT_SCOPE_PREFIX,
	parseScope,
	useSkillDeleteRule,
	useSkillScopeDisplay,
	useSkillSourceReasons,
} from '../skills.utils';

const INSTANCE_SCOPE = 'instance';

/** Empty means no filter, so the filters dropdown counts only the set ones. */
type SkillFilters = {
	/** A scope kind. */
	scope: string;
	agentId: string;
	createdById: string;
	sourceIds: string[];
};

const FILTER_KEYS: Array<keyof SkillFilters> = ['scope', 'agentId', 'createdById', 'sourceIds'];
const NO_FILTERS: SkillFilters = { scope: '', agentId: '', createdById: '', sourceIds: [] };

const SkillCatalog = defineAsyncComponent(
	async () => await import('@/features/settings/context/catalog/SkillCatalog.vue'),
);

const i18n = useI18n();
const $style = useCssModule();
const router = useRouter();
const route = useRoute();
const documentTitle = useDocumentTitle();
const message = useMessage();
const uiStore = useUIStore();
const projectsStore = useProjectsStore();
const skillsStore = useSkillsStore();
const settingsStore = useSettingsStore();
const sourceControlStore = useSourceControlStore();
const isProtectedInstance = computed(() => sourceControlStore.preferences.branchReadOnly);
const assistantSkillsEnabled = computed(
	() => settingsStore.moduleSettings['instance-ai']?.enabled === true,
);
const posthogStore = usePostHog();
const { deleteBlockedReason } = useSkillDeleteRule();
const telemetry = useTelemetry();
const skillTelemetry = useSkillTelemetry(route.query.skillsFrom);
const { showError, showMessage } = useToast();
const { scopeDisplay } = useSkillScopeDisplay();
const { failedSkillReason, reasonText } = useSkillSourceReasons();
const { skillSyncEnabled, catalogEnabled, catalogTargets } = useSkillsDiscoverExperiment();
const rbacStore = useRBACStore();
const canManageSkillSync = computed(() => rbacStore.hasScope('skill:manage'));
const skillSyncManagedByEnv = computed(
	() => settingsStore.moduleSettings.skills?.skillSyncManagedByEnv === true,
);
const skillSyncSaving = ref(false);

async function isSkillSyncTurnedOff() {
	await settingsStore.getModuleSettings().catch(() => undefined);
	return !skillSyncEnabled.value;
}

async function onSkillSyncEnabledChange(enabled: boolean) {
	skillSyncSaving.value = true;
	try {
		await skillsStore.setSkillSyncEnabled(enabled);
	} catch (error) {
		showError(error, i18n.baseText('settings.context.skills.skillSync.saveError'));
	} finally {
		skillSyncSaving.value = false;
	}
}
const {
	showRecommendedSkills,
	hasVariant: hasRecommendedSkillsVariant,
	trackExposure: trackRecommendedSkillsExposure,
	trackSkillAdded: trackRecommendedSkillAdded,
	forgetDeletedSkill: forgetDeletedRecommendedSkill,
} = useRecommendedSkillsExperiment();
const connectOpen = ref(false);
const catalogPreset = ref<SkillSourcePreset>();
const catalogSourcesState = ref<'loading' | 'ready' | 'error'>('loading');
const connectTelemetry = ref<SkillTelemetryContext>();
const activeView = computed(() =>
	catalogEnabled.value &&
	(route.query.view === 'discover' || typeof route.query.catalogSkill === 'string')
		? 'discover'
		: 'installed',
);
const catalogDetailOpen = computed(
	() => catalogEnabled.value && activeView.value === 'discover' && !!route.query.catalogSkill,
);
const viewTabs = computed(() => [
	{ value: 'installed', label: i18n.baseText('settings.context.skills.catalog.installed') },
	{ value: 'discover', label: i18n.baseText('settings.context.skills.catalog.discover') },
]);

async function onViewChange(view: string) {
	if (view === activeView.value) return;
	await router.push({ query: { view } });
}

function onCatalogSelect(entry: SkillCatalogEntry) {
	if (uploadBusy.value) return;
	dropPendingUpload();
	connectTelemetry.value = skillTelemetry.startAdding('discover_detail', {
		catalog_skill_id: entry.id,
	});
	catalogPreset.value = {
		name: entry.name,
		description: i18n.baseText(entry.descriptionKey),
		url: entry.url,
		location: entry.location,
	};
	connectOpen.value = true;
}

const movingSource = ref<SkillSourceListItem | null>(null);
/** The skill that the row Move action opened, with what its move dialog needs. */
const movingSkill = ref<{
	detail: SkillDetail;
	currentScope: string;
	destinations: AgentSkillModalScopeOption[];
	blockedReasons: Map<string, string>;
} | null>(null);
const skillMoveBusy = ref(false);
const { workflowScopeBlockedReasons } = useSkillWorkflowScopeRule();
const focusedSourceId = ref<string | null>(null);
const recommendedOpen = ref(false);
const sourceToDelete = ref<SkillSourceListItem>();
const sourceToReplaceCredential = ref<SkillSourceListItem>();

const usersStore = useUsersStore();
const defaultTableOptions: TableOptions = {
	page: 0,
	itemsPerPage: SKILLS_DEFAULT_PAGE_SIZE,
	sortBy: CONTEXT_DEFAULT_SORT_BY,
};
const tableOptions = useLocalStorage<TableOptions>(
	() => `n8n-skills-pagination:${usersStore.currentUserId ?? 'anonymous'}`,
	{ ...defaultTableOptions },
	{
		// Another tab must not move this table while the user reads it.
		listenToStorageChanges: false,
		serializer: {
			read(value) {
				const saved: unknown = JSON.parse(value);
				if (!isRecord(saved)) return { ...defaultTableOptions };
				return {
					page:
						typeof saved.page === 'number' && Number.isSafeInteger(saved.page) && saved.page >= 0
							? saved.page
							: 0,
					itemsPerPage:
						typeof saved.itemsPerPage === 'number' &&
						PREFERENCES_PAGE_SIZES.includes(saved.itemsPerPage)
							? saved.itemsPerPage
							: SKILLS_DEFAULT_PAGE_SIZE,
					sortBy: CONTEXT_DEFAULT_SORT_BY,
				};
			},
			write: ({ page, itemsPerPage }) => JSON.stringify({ page, itemsPerPage }),
		},
	},
);
const search = ref('');
const filters = ref<SkillFilters>({ ...NO_FILTERS });
const agentOptions = ref<SkillAgentOption[]>([]);
const selectedAgent = ref<SkillAgentOption | null>(null);
const agentsLoading = ref(false);
// The picked agent stays in the list when the current search does not return it.
const agentFilterOptions = computed(() =>
	selectedAgent.value && !agentOptions.value.some((agent) => agent.id === selectedAgent.value?.id)
		? [selectedAgent.value, ...agentOptions.value]
		: agentOptions.value,
);
const agentItems = computed(() =>
	agentFilterOptions.value.map((agent) => ({ value: agent.id, label: agent.name })),
);
const creators = ref<SkillUserDto[]>([]);
const loadFailed = ref(false);
const mcpSkillsEnabled = computed(() => {
	const { mcp } = settingsStore.moduleSettings;
	return (
		mcp?.mcpAccessEnabled === true &&
		mcp.skillsEnabled &&
		posthogStore.isFeatureEnabled(MCP_SKILLS_EXTENSION_FLAG)
	);
});

// The empty states describe the rows on screen, so they follow the query that loaded
// them, not the live search input.
const loadedFiltered = ref(false);
const hasLoaded = ref(false);
// Each search reloads the list. Only the first load shows the loading rows, so a search
// keeps the previous rows until the new ones arrive.
const showLoading = computed(() => skillsStore.loading && !hasLoaded.value);
// A failed load also reports zero rows, so neither empty state must stand in for it.
const emptyState = computed<'none' | 'noSkills' | 'noResults'>(() => {
	if (!hasLoaded.value || loadFailed.value || skillsStore.count > 0) return 'none';
	return loadedFiltered.value ? 'noResults' : 'noSkills';
});

const scopeFilterOptions = computed(() =>
	(
		[
			['instance', 'settings.context.skills.filter.instance'],
			['project', 'settings.context.skills.filter.project'],
		] as const
	).map(([value, key]) => ({ value, label: i18n.baseText(key) })),
);

/** The name of a creator, or the email when the name is unknown. */
function creatorLabel(creator: SkillUserDto): string {
	return preferenceUserName(creator) || creator.id;
}

const creatorItems = computed(() =>
	creators.value.map((creator) => ({
		value: creator.id,
		label: creatorLabel(creator),
	})),
);

const sourceFilterOptions = computed(() =>
	skillsStore.sources
		.map((source) => {
			const { label: scope } = scopeDisplay({
				...source,
				scope: source.projectId ? 'project' : 'instance',
			});
			return {
				value: source.id,
				label: `${sourceLineOf(source)} · ${scope}`,
			};
		})
		.sort((a, b) => a.label.localeCompare(b.label)),
);

function scopeQuery(scope: string): Pick<SkillListQuery, 'scope'> {
	const parsed = skillScopeSchema.safeParse(scope);
	return parsed.success ? { scope: parsed.data } : {};
}

// Paging, sort, search and filters run on the server: the count and the page both
// describe the matching skills, and the page is the only slice the browser holds.
function listQuery(page: number, itemsPerPage: number): SkillListQuery {
	const term = search.value.trim();
	const { scope, agentId, createdById, sourceIds } = filters.value;
	const sortBy = toSortOption(tableOptions.value.sortBy, SKILLS_SORT_OPTIONS);
	return {
		skip: page * itemsPerPage,
		take: itemsPerPage,
		...(term ? { search: term } : {}),
		...scopeQuery(scope),
		...(agentId ? { agentId } : {}),
		...(createdById ? { createdById } : {}),
		...(sortBy ? { sortBy } : {}),
		// With Skill Sync, each source heads its synced skills.
		...(skillSyncEnabled.value
			? {
					groupBy: 'source' as const,
					page,
					...(sourceIds.length > 0 ? { sourceIds: sourceIds.join(',') } : {}),
					...(collapsedSourceIds.value.length > 0
						? { collapsedSourceIds: collapsedSourceIds.value.join(',') }
						: {}),
				}
			: {}),
	};
}

/**
 * Where a new skill can live: the instance, the personal project and the team projects
 * that the user may write to.
 */
const scopeOptions = computed<AgentSkillModalScopeOption[]>(() => {
	if (isProtectedInstance.value) return [];
	const options: AgentSkillModalScopeOption[] = [];
	if (canWriteInstanceSkillScope()) {
		options.push({
			value: INSTANCE_SCOPE,
			label: i18n.baseText('settings.context.skills.scope.instance'),
			icon: 'globe',
			target: { projectId: null },
		});
	}
	const personalProject = projectsStore.personalProject;
	if (personalProject && canWriteProjectSkillScope(personalProject.id)) {
		options.push({
			value: `${PROJECT_SCOPE_PREFIX}${personalProject.id}`,
			label: i18n.baseText('settings.context.skills.scope.personalProject'),
			icon: 'user',
			projectIcon: personalProject.icon,
			target: { projectId: personalProject.id },
		});
	}
	for (const project of projectsStore.myProjects) {
		if (project.type !== 'team' || !canWriteProjectSkillScope(project.id)) continue;
		options.push({
			value: `${PROJECT_SCOPE_PREFIX}${project.id}`,
			label: project.name ?? project.id,
			icon: 'layers',
			projectIcon: project.icon,
			target: { projectId: project.id },
		});
	}
	return options;
});

const catalogScopeOptions = computed(() => {
	if (catalogSourcesState.value !== 'ready') return [];
	const installedScopes = skillsStore.sources
		.filter((source) =>
			source.catalogSkills?.some((skill) => skill.catalogSkillId === route.query.catalogSkill),
		)
		.map((source) => source.projectId);
	if (installedScopes.includes(null)) return [];
	return scopeOptions.value.filter(
		({ target }) =>
			target &&
			catalogTargets.value.includes(target.projectId) &&
			!installedScopes.includes(target.projectId),
	);
});

// Only the newest load updates the page state, so a slow earlier search cannot win.
const { next: nextLoad } = useLatestFetch();

async function load(focusSourceId?: string) {
	const isLatest = nextLoad();
	const { page = 0, itemsPerPage = SKILLS_DEFAULT_PAGE_SIZE } = tableOptions.value;
	const query = { ...listQuery(page, itemsPerPage), ...(focusSourceId ? { focusSourceId } : {}) };
	// Sort and paging do not narrow the list, so they do not count as filters.
	const filtered = [
		query.search,
		query.scope,
		query.agentId,
		query.createdById,
		query.sourceIds,
	].some((value) => value !== undefined);
	try {
		await skillsStore.fetchSkills(query);
		if (!isLatest()) return;
		// Deleting the last rows of a page can leave the page past the end.
		const lastPage = Math.max(
			0,
			(skillsStore.pageCount ?? Math.ceil(skillsStore.count / itemsPerPage)) - 1,
		);
		if (skillsStore.page !== undefined && skillsStore.page !== page) {
			tableOptions.value = { ...tableOptions.value, page: skillsStore.page };
		}
		if (skillsStore.page === undefined && page > lastPage) {
			tableOptions.value = { ...tableOptions.value, page: lastPage };
			await skillsStore.fetchSkills(listQuery(lastPage, itemsPerPage));
			if (!isLatest()) return;
		}
		loadFailed.value = false;
		loadedFiltered.value = filtered;
	} catch (error) {
		if (!isLatest()) return;
		if (query.groupBy === 'source' && (await isSkillSyncTurnedOff())) return;
		if (!isLatest()) return;
		loadFailed.value = true;
		showError(error, i18n.baseText('settings.context.skills.error.load'));
	} finally {
		if (isLatest()) hasLoaded.value = true;
	}
}

async function onOptionsUpdate(options: TableOptions) {
	tableOptions.value = {
		...options,
		sortBy: keepSortOnClear(tableOptions.value.sortBy, options.sortBy),
	};
	await load();
}

/** A new filter starts at the first page. */
async function resetPage() {
	tableOptions.value = { ...tableOptions.value, page: 0 };
	await load();
}

const onSearch = useDebounceFn(resetPage, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

async function setFilter(key: Exclude<keyof SkillFilters, 'sourceIds'>, value: unknown) {
	// A cleared select reports an empty value, not an empty string.
	filters.value = { ...filters.value, [key]: typeof value === 'string' ? value : '' };
	await resetPage();
}

function onSourceFilter(value: string | string[] | undefined) {
	const sourceIds = Array.isArray(value) ? value : value ? [value] : [];
	filters.value = { ...filters.value, sourceIds };
	void resetPage();
}

/** Keeps the picked agent, so its name still shows when a later search leaves it out. */
async function onAgentFilter(value: unknown) {
	selectedAgent.value = agentFilterOptions.value.find((agent) => agent.id === value) ?? null;
	await setFilter('agentId', value);
}

// Only the newest search fills the options, so a slow earlier one cannot win.
const { next: nextAgentSearch } = useLatestFetch();

/** The agent filter searches on the server and lists a capped page of matches. */
async function searchAgents(term = '') {
	const isLatest = nextAgentSearch();
	agentsLoading.value = true;
	try {
		const agents = await skillsStore.fetchAgents(term.trim() ? { search: term.trim() } : {});
		if (isLatest()) agentOptions.value = agents;
	} catch {
		// The filter is optional: a failed search leaves the previous options.
	} finally {
		if (isLatest()) agentsLoading.value = false;
	}
}

const searchAgentsDebounced = useDebounceFn(
	searchAgents,
	getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH),
);

// The combobox writes the selected label, or the raw id, into the input and emits it
// as a search, including when the menu closes. That text is not a query.
let requestedAgentQuery = '';

function onAgentSearch(term: string) {
	const selected = selectedAgent.value;
	const query = term === selected?.id || term === selected?.name ? '' : term;
	if (query === requestedAgentQuery) return;
	requestedAgentQuery = query;
	void searchAgentsDebounced(query);
}

// Only the newest read fills the creators, so a slow earlier one cannot win.
const { next: nextCreatorsLoad } = useLatestFetch();

async function loadCreators() {
	const isLatest = nextCreatorsLoad();
	try {
		const users = await skillsStore.fetchCreators();
		if (!isLatest()) return;
		creators.value = [...users].sort((a, b) => creatorLabel(a).localeCompare(creatorLabel(b)));
	} catch {
		// The filter is optional: a failed read leaves the previous options.
	}
}

async function resetFilters() {
	filters.value = { ...NO_FILTERS };
	selectedAgent.value = null;
	await resetPage();
}

const initialLoadComplete = ref(false);
whenever(
	() => initialLoadComplete.value && activeView.value === 'installed',
	async () => await Promise.all([searchAgents(), loadCreators()]),
	{ once: true },
);

function openModal(data: AgentSkillModalData) {
	// The skill modal is shared, so a late upload must not replace what opens now.
	dropPendingUpload();
	uiStore.openModalWithData({ name: AGENT_SKILL_MODAL_KEY, data });
}

/**
 * Opens the create modal. Without `preset` it starts at the SKILL.md upload step, which also
 * offers "Add manually". The create menu presets the form step, or a skill the user uploaded.
 */
function openCreateModal(
	preset: Pick<AgentSkillModalData, 'initialStep' | 'skill' | 'initialMethod'> = {},
	onCreated?: (skillId: string) => void,
	attribution?: SkillTelemetryContext,
) {
	const options = scopeOptions.value;
	if (options.length === 0) return;
	const createTelemetry = attribution ?? skillTelemetry.startAdding(createEntryPoint());
	openModal({
		...preset,
		scopeOptions: options,
		initialScope: options[0].value,
		...(mcpSkillsEnabled.value ? { availableToMCP: false } : {}),
		existingSkillNames: [],
		getDefaultName: async (scopeValue) =>
			await skillsStore.fetchNewSkillName({
				...parseScope(scopeValue),
				name: i18n.baseText('agents.builder.skills.defaultName'),
			}),
		onConfirm: async ({ skill, scope, method, availableToMCP }) =>
			await onCreate(
				skill,
				scope ?? options[0].value,
				method,
				availableToMCP,
				onCreated,
				createTelemetry,
			),
	});
}

function onRecommendedSkillSelect(
	entryPoint: RecommendedSkillsEntryPoint,
	recommended: RecommendedSkillSelection,
) {
	openCreateModal(
		{ skill: recommended.skill },
		(skillId) => trackRecommendedSkillAdded(recommended.id, skillId, entryPoint),
		skillTelemetry.startAdding(
			entryPoint === 'empty_state' ? 'recommended_empty_state' : 'recommended_dialog',
			{ recommended_skill_id: recommended.id },
		),
	);
}

function createEntryPoint() {
	return emptyState.value === 'noSkills' ? 'skills_empty_state' : 'skills_create_menu';
}

type CreateAction =
	| 'recommended'
	| 'github'
	| 'uploadFolder'
	| 'uploadFile'
	| 'uploadZip'
	| 'manual';

// One upload at a time. An upload is dropped when another skill action starts or the
// user leaves the page, so its late result opens no modal and shows no toast.
const uploadBusy = ref(false);
let pendingUpload: object | null = null;

function dropPendingUpload() {
	pendingUpload = null;
	uploadBusy.value = false;
}

onBeforeUnmount(dropPendingUpload);

// "Recommended skills" and "Connect to GitHub" are behind flags. The other items are for everyone.
const createMenuItems = computed<Array<ActionDropdownItem<CreateAction>>>(() => [
	...(skillSyncEnabled.value
		? [
				{
					id: 'github' as const,
					label: i18n.baseText('settings.context.skills.actions.connectGithub'),
					icon: 'git-branch' as const,
					testId: 'skills-create-github',
				},
			]
		: []),
	{
		id: 'uploadFolder',
		label: i18n.baseText('settings.context.skills.actions.uploadFolder'),
		icon: 'folder-open',
		testId: 'skills-create-upload-folder',
		disabled: uploadBusy.value,
	},
	{
		id: 'uploadFile',
		label: i18n.baseText('settings.context.skills.actions.uploadSkillFile'),
		icon: 'file-text',
		testId: 'skills-create-upload-file',
		disabled: uploadBusy.value,
	},
	{
		id: 'uploadZip',
		label: i18n.baseText('settings.context.skills.actions.uploadZip'),
		icon: 'file-archive',
		testId: 'skills-create-upload-zip',
		disabled: uploadBusy.value,
	},
	{
		id: 'manual',
		label: i18n.baseText('settings.context.skills.actions.createManually'),
		icon: 'pen',
		testId: 'skills-create-manual',
	},
	...(showRecommendedSkills.value
		? [
				{
					id: 'recommended' as const,
					label: i18n.baseText('experiments.recommendedSkills.menuItem'),
					icon: 'sparkles' as const,
					testId: 'skills-create-recommended',
				},
			]
		: []),
]);

const recommendedSkillsEligible = computed(
	() =>
		activeView.value === 'installed' &&
		emptyState.value === 'noSkills' &&
		skillsStore.collapsedSources.length === 0 &&
		scopeOptions.value.length > 0,
);

const showRecommendedEmptyState = computed(
	() => recommendedSkillsEligible.value && showRecommendedSkills.value,
);

watch(
	() => recommendedSkillsEligible.value && hasRecommendedSkillsVariant.value,
	(eligible) => {
		if (eligible) trackRecommendedSkillsExposure();
	},
);

const emptyStateCreateMenuItems = computed(() =>
	createMenuItems.value.filter(({ id }) => id !== 'recommended'),
);

const skillFolderInput = useTemplateRef<HTMLInputElement>('skillFolderInput');
const skillFileInput = useTemplateRef<HTMLInputElement>('skillFileInput');
const skillZipInput = useTemplateRef<HTMLInputElement>('skillZipInput');
const { importSkillFiles, importSkillZip } = useAgentSkillImport();
/** A ZIP with more than one skill: the import dialog lists them. */
const zipImport = ref<{ skills: ImportedSkill[]; telemetry?: SkillTelemetryContext }>();

function onCreateMenuSelect(action: CreateAction) {
	if (action === 'uploadFolder') skillFolderInput.value?.click();
	else if (action === 'uploadFile') skillFileInput.value?.click();
	else if (action === 'uploadZip') skillZipInput.value?.click();
	else if (action === 'manual') openCreateModal({ initialStep: 'manual' });
	else {
		dropPendingUpload();
		if (action === 'recommended') recommendedOpen.value = true;
		else {
			catalogPreset.value = undefined;
			connectTelemetry.value = skillTelemetry.startAdding(createEntryPoint());
			connectOpen.value = true;
		}
	}
}

/**
 * Reads the picked files. One skill opens the form for review. More skills, which only a ZIP
 * can hold, open the import dialog.
 */
async function readUpload(event: Event, read: (files: File[]) => Promise<ImportedSkill[]>) {
	const input = event.target;
	if (!(input instanceof HTMLInputElement)) return;
	const files = Array.from(input.files ?? []);
	// Cleared so that the same pick fires a change event again.
	input.value = '';
	if (files.length === 0 || uploadBusy.value) return;
	const attribution = skillTelemetry.startAdding(createEntryPoint());
	const request = {};
	pendingUpload = request;
	uploadBusy.value = true;
	try {
		const skills = await read(files);
		if (pendingUpload !== request) return;
		if (skills.length === 1) {
			openCreateModal({ skill: skills[0].skill, initialMethod: 'upload' }, undefined, attribution);
		} else {
			zipImport.value = { skills, telemetry: attribution };
		}
	} catch (error) {
		if (pendingUpload !== request) return;
		showError(
			new Error(importErrorMessage(error)),
			i18n.baseText('settings.context.skills.upload.error'),
		);
	} finally {
		if (pendingUpload === request) dropPendingUpload();
	}
}

/** The same texts as the upload step in the modal, so both paths read alike. */
function importErrorMessage(error: unknown): string {
	if (!(error instanceof AgentSkillImportError)) {
		return i18n.baseText('agents.builder.skills.import.invalidFolder');
	}
	const reason = i18n.baseText(error.i18nKey, { interpolate: error.interpolate });
	if (!error.skillPath) return reason;
	return i18n.baseText('settings.context.skills.upload.zipSkillError', {
		interpolate: { path: error.skillPath, reason },
	});
}

async function onSkillFilesPicked(event: Event) {
	await readUpload(event, async (files) => [
		{ location: '/', skill: await importSkillFiles(files) },
	]);
}

async function onSkillZipPicked(event: Event) {
	await readUpload(event, async (files) => await importSkillZip(files[0]));
}

async function onZipSkillsImported(count: number) {
	showMessage({
		title: i18n.baseText('settings.context.skills.zipImport.success', {
			interpolate: { count },
			adjustToNumber: count,
		}),
		type: 'success',
	});
	void loadCreators();
	await load();
}

type FailedSkill = SkillSourceConnected['response']['failed'][number];

/** Names each skill that did not come in, with why. */
function failedNames(failed: FailedSkill[]): string {
	return failed
		.map((item) =>
			i18n.baseText('settings.context.skills.connect.failed.item', {
				interpolate: { name: item.name ?? item.key, reason: failedSkillReason(item.reason) },
			}),
		)
		.join(', ');
}

/** The imported skills are new rows, so the list reloads. Skills that did not come in are named. */
async function onSourceConnected({ response, sourceLabel, scopeLabel }: SkillSourceConnected) {
	const failed = response.failed.length > 0 ? failedNames(response.failed) : '';
	if (response.imported.length > 0) {
		await onViewChange('installed');
		showMessage({
			title: i18n.baseText('settings.context.skills.connect.success', {
				interpolate: {
					count: response.imported.length,
					scope: scopeLabel,
					repo: sourceLabel,
				},
				adjustToNumber: response.imported.length,
			}),
			...(failed
				? {
						message: i18n.baseText('settings.context.skills.connect.failed', {
							interpolate: { names: failed },
						}),
					}
				: {}),
			type: failed ? 'warning' : 'success',
		});
	} else {
		showMessage({
			title: i18n.baseText('settings.context.skills.connect.error.connect'),
			message: i18n.baseText('settings.context.skills.connect.failed', {
				interpolate: { names: failed },
			}),
			type: 'error',
		});
	}
	void loadCreators();
	// The new source gets its group row.
	await Promise.all([load(), loadSources()]);
}

/**
 * The row is the feedback for a create or a save, as on the preferences page. The list
 * keeps the search and the scope filter, so a skill they hide gets a message instead.
 */
function confirmIfHidden(skillId: string, key: 'created' | 'saved') {
	if (skillsStore.skills.some((item) => item.id === skillId)) return;
	showMessage({
		title: i18n.baseText(
			key === 'created'
				? 'settings.context.skills.create.hidden'
				: 'settings.context.skills.save.hidden',
		),
		type: 'success',
	});
}

/**
 * A refused save keeps the modal open, so the user keeps what they typed. A taken name
 * shows on the name field, any other error in a toast.
 */
function saveFailed(error: unknown): AgentSkillConfirmFailure {
	if (isSkillNameTakenError(error)) {
		return { saved: false, nameError: i18n.baseText('settings.context.skills.error.nameTaken') };
	}
	showError(error, i18n.baseText('settings.context.skills.error.save'));
	return { saved: false };
}

async function onCreate(
	skill: AgentSkill,
	scopeValue: string,
	method?: SkillCreateMethod,
	availableToMCP?: boolean,
	onCreated?: (skillId: string) => void,
	attribution?: SkillTelemetryContext,
): Promise<AgentSkillConfirmFailure | undefined> {
	let createdId: string;
	try {
		createdId = (
			await skillsStore.createSkill({
				...parseScope(scopeValue),
				skill,
				...(method ? { method } : {}),
				availableToMCP,
				telemetry: attribution,
			})
		).id;
	} catch (error) {
		return saveFailed(error);
	}
	onCreated?.(createdId);
	// The creator may be new to the list. The table does not wait for the filter options.
	void loadCreators();
	await load();
	confirmIfHidden(createdId, 'created');
	return undefined;
}

/** The value of the scope picker for a saved skill. */
function scopeValueOf(skill: Pick<SkillListItem, 'scope' | 'projectId'>): string {
	if (skill.scope === 'project' && skill.projectId)
		return `${PROJECT_SCOPE_PREFIX}${skill.projectId}`;
	return skill.scope;
}

/**
 * Why the scope of a saved skill cannot change, if it cannot. A move needs the delete
 * permission where the skill is, because it takes the skill out of that scope. A skill in
 * use can still move: the modal warns about a scope that drops an agent.
 */
function scopeLock(
	detail: Pick<SkillDetail, 'canDelete' | 'syncedFrom'>,
): Pick<AgentSkillModalData, 'scopeLockedReason'> {
	// A synced skill moves only with its source, until the user stops syncing it.
	if (detail.syncedFrom) {
		const offKey = detail.syncedFrom.canStopSyncing
			? 'settings.context.skills.synced.scopeLockedSyncOffCanStop'
			: 'settings.context.skills.synced.scopeLockedSyncOff';
		return {
			scopeLockedReason: i18n.baseText(
				skillSyncEnabled.value ? 'settings.context.skills.synced.scopeLocked' : offKey,
				{
					interpolate: { repo: detail.syncedFrom.label },
				},
			),
		};
	}
	if (!detail.canDelete) {
		return { scopeLockedReason: i18n.baseText('settings.context.skills.modal.scope.noDelete') };
	}
	return {};
}

/** `show` opens the editor with the Versions panel. */
async function openEditModal(item: Pick<SkillListItem, 'id'>, show?: 'versions') {
	try {
		const detail = await skillsStore.fetchSkill(item.id);
		telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_OPENED_SKILL, {
			skill_id: detail.id,
			scope: detail.scope,
			...(detail.projectId ? { project_id: detail.projectId } : {}),
			read_only: !detail.canEdit,
		});
		// A move from the editor changes the saved scope while the editor stays open.
		let currentValue = scopeValueOf(detail);
		// The current scope is listed even when the user could not create a skill there.
		const options = scopeOptions.value.some((option) => option.value === currentValue)
			? scopeOptions.value
			: [
					{ value: currentValue, ...scopeDisplay(detail), projectIcon: detail.projectIcon },
					...scopeOptions.value,
				];
		// A restore keeps the modal open, so the next save must send the hash it produced.
		let baseSkillHash = detail.skillHash;
		openModal({
			skill: detail.skill,
			skillId: detail.id,
			readOnly: !detail.canEdit,
			...(detail.syncedFrom ? { syncedFrom: detail.syncedFrom } : {}),
			...(assistantSkillsEnabled.value
				? { availableToAssistant: detail.availableToAssistant }
				: {}),
			scopeOptions: options,
			initialScope: currentValue,
			projectType: detail.projectType,
			projectIcon: detail.projectIcon,
			...(mcpSkillsEnabled.value ? { availableToMCP: detail.availableToMCP } : {}),
			...scopeLock(detail),
			usedBy: detail.usedBy,
			existingSkillNames: [],
			latestVersion: detail.latestVersion,
			initialVersionsOpen: show === 'versions',
			onDelete: async () => await onDelete(detail, () => uiStore.closeModal(AGENT_SKILL_MODAL_KEY)),
			deleteDisabledReason: deleteBlockedReason(detail),
			...(detail.syncedFrom?.canStopSyncing
				? {
						onStopSyncing: async () =>
							await onStopSyncing(detail, () => uiStore.closeModal(AGENT_SKILL_MODAL_KEY)),
					}
				: {}),
			onConfirm: async ({ skill, scope, availableToAssistant, availableToMCP }) =>
				await onSave(
					detail.id,
					// The source holds the content of a synced skill, so its save sends availability only.
					detail.syncedFrom ? undefined : skill,
					baseSkillHash,
					scope !== currentValue ? scope : undefined,
					availableToAssistant,
					availableToMCP,
					(skillHash) => (baseSkillHash = skillHash),
				),
			// A move saves only the scope, so the editor's unsaved edits stay out of it.
			onMove: async (destination) => {
				const failure = await onSave(
					detail.id,
					undefined,
					baseSkillHash,
					destination,
					undefined,
					undefined,
					(skillHash) => (baseSkillHash = skillHash),
				);
				if (failure) {
					return failure.nameError
						? { moved: false, reason: nameTakenReason(options, destination) }
						: { moved: false };
				}
				currentValue = destination;
				return { moved: true };
			},
		});
	} catch (error) {
		showError(error, i18n.baseText('settings.context.skills.error.loadOne'));
	}
}

/** Saves the next version. There are no drafts: what the modal shows is what gets saved. */
/** `newScope` is set when the user picked another scope: the save also moves the skill. */
/** Without `skill`, the save keeps the content and changes only the other fields. */
async function onSave(
	id: string,
	skill: AgentSkill | undefined,
	baseSkillHash: string,
	newScope?: string,
	availableToAssistant?: boolean,
	availableToMCP?: boolean,
	onSaved?: (skillHash: string) => void,
): Promise<AgentSkillConfirmFailure | undefined> {
	let created: boolean;
	try {
		const saved = await skillsStore.saveSkill(id, {
			...(skill
				? {
						name: skill.name,
						description: skill.description,
						instructions: skill.instructions,
						// An empty list clears the references, where an absent one would keep them.
						references: skill.references ?? [],
					}
				: {}),
			baseSkillHash,
			...(newScope ? parseScope(newScope) : {}),
			...(availableToAssistant !== undefined ? { availableToAssistant } : {}),
			availableToMCP,
		});
		created = saved.created;
		onSaved?.(saved.skillHash);
	} catch (error) {
		return saveFailed(error);
	}
	// Scope and availability changes do not create a content version.
	if (
		created ||
		newScope !== undefined ||
		availableToAssistant !== undefined ||
		availableToMCP !== undefined
	) {
		await load();
		confirmIfHidden(id, 'saved');
	} else {
		showMessage({ title: i18n.baseText('settings.context.skills.save.noChanges'), type: 'info' });
	}
	return undefined;
}

/** The row has no content or agent list, so the move reads the skill first. */
async function openMoveDialog(item: Pick<SkillListItem, 'id'>) {
	try {
		const detail = await skillsStore.fetchSkill(item.id);
		const currentValue = scopeValueOf(detail);
		movingSkill.value = {
			detail,
			currentScope: scopeDisplay(detail).label,
			destinations: scopeOptions.value.filter(({ value }) => value !== currentValue),
			blockedReasons: workflowScopeBlockedReasons(
				detail.skill,
				currentValue,
				scopeOptions.value.map(({ value }) => value),
			),
		};
	} catch (error) {
		showError(error, i18n.baseText('settings.context.skills.error.loadOne'));
	}
}

/** Why a move failed when the destination already has a skill with the name. */
function nameTakenReason(destinations: AgentSkillModalScopeOption[], scope: string): string {
	const destination = destinations.find(({ value }) => value === scope)?.label ?? '';
	return i18n.baseText('settings.context.skills.moveSkill.nameTaken', {
		interpolate: { destination },
	});
}

/** Blocks a destination that already has a skill with this name, and says why. */
function blockTakenName(moving: NonNullable<typeof movingSkill.value>, scope: string) {
	const reasons = new Map(moving.blockedReasons);
	reasons.set(scope, nameTakenReason(moving.destinations, scope));
	movingSkill.value = { ...moving, blockedReasons: reasons };
}

/** A move is a save in the new scope that keeps the content. */
async function onSkillMoveConfirm(scope: string) {
	const moving = movingSkill.value;
	if (!moving) return;
	skillMoveBusy.value = true;
	try {
		const failure = await onSave(moving.detail.id, undefined, moving.detail.skillHash, scope);
		if (failure) {
			// The dialog has no name field, so a taken name blocks this destination instead.
			if (failure.nameError) blockTakenName(moving, scope);
			return;
		}
		movingSkill.value = null;
		// A skill that the filters now hide already got its own message.
		if (skillsStore.skills.some(({ id }) => id === moving.detail.id)) {
			showMessage({
				title: i18n.baseText('settings.context.skills.moveSkill.success'),
				type: 'success',
			});
		}
	} finally {
		skillMoveBusy.value = false;
	}
}

/** The list row has no content, so the download reads the latest version first. */
async function onDownload(item: Pick<SkillListItem, 'id'>) {
	try {
		const detail = await skillsStore.fetchSkill(item.id);
		const { blob, fileName, format } = await exportAgentSkill(detail.skill);
		saveAs(blob, fileName);
		telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_DOWNLOADED_SKILL, {
			skill_id: detail.id,
			scope: detail.scope,
			...(detail.projectId ? { project_id: detail.projectId } : {}),
			format,
		});
	} catch (error) {
		showError(error, i18n.baseText('settings.context.skills.error.download'));
	}
}

/** The skill that the delete dialog asks about. */
const pendingDelete = ref<{
	skill: SkillListItem;
	source: SkillSourceListItem | undefined;
	usageNotice: VNode | null;
	onDeleted?: () => void;
} | null>(null);
const removeSourceOnDelete = ref(false);
const DeleteUsageNotice = () => pendingDelete.value?.usageNotice ?? null;
/** Only the latest delete opens the dialog, so a slow lookup cannot swap the skill in it. */
let latestDeleteRequest = 0;

/** `onDeleted` runs as soon as the delete succeeds, before the list reloads. */
async function onDelete(skill: SkillListItem, onDeleted?: () => void) {
	const source = skillsStore.sources.find(
		(item) =>
			skillSyncEnabled.value &&
			item.id === skill.sourceId &&
			item.skillCount === 1 &&
			item.canDelete,
	);
	const request = ++latestDeleteRequest;
	// A delete takes the skill out of the custom MCP servers that serve it.
	const usageNotice = await mcpServerUsageNotice('skill', skill.id);
	if (request !== latestDeleteRequest) return;
	removeSourceOnDelete.value = false;
	pendingDelete.value = { skill, source, usageNotice, onDeleted };
}

async function confirmDelete() {
	if (!pendingDelete.value) return;
	const { skill, source, onDeleted } = pendingDelete.value;
	const removeSource = removeSourceOnDelete.value;
	pendingDelete.value = null;
	try {
		if (source && removeSource) {
			await skillsStore.deleteSource(source.id, { onlySkillId: skill.id });
		} else {
			await skillsStore.deleteSkill(skill.id);
		}
		forgetDeletedRecommendedSkill(skill.id);
		onDeleted?.();
		showMessage({
			title: i18n.baseText('settings.context.skills.delete.success'),
			type: 'success',
		});
	} catch (error) {
		// An agent may have attached the skill since the list loaded: that answers 409.
		// The source delete names its agents in a payload, which a toast cannot list.
		const block = skillSourceDeleteBlockSchema.safeParse(
			error instanceof ResponseError && error.httpStatusCode === 409 ? error.meta : undefined,
		);
		if (block.success) {
			const count = block.data.agents.length + block.data.hiddenAgents;
			showMessage({
				title: i18n.baseText('settings.context.skills.error.delete'),
				message: i18n.baseText('settings.context.skills.delete.inUse', {
					interpolate: { count },
					adjustToNumber: count,
				}),
				type: 'error',
				duration: 0,
			});
		} else {
			showError(error, i18n.baseText('settings.context.skills.error.delete'));
		}
	}
	// The deleted skill may have been the last one of its creator.
	void loadCreators();
	// The source of a synced skill counts one skill less.
	await Promise.all([load(), loadSources()]);
}

/**
 * The skill keeps its versions and becomes a normal skill that the user can edit. The row
 * menu and the modal both use this. The modal closes, as in the prototype, and the list
 * reloads with the row editable.
 */
async function onStopSyncing(skill: SkillListItem, onStopped?: () => void) {
	const name = skill.name;
	const confirmed = await message.confirm(
		h('div', { class: $style.confirmation }, [
			h(
				'p',
				i18n.baseText('settings.context.skills.stopSyncing.confirm.message', {
					interpolate: { scope: scopeDisplay(skill).label },
				}),
			),
			h(
				'p',
				i18n.baseText('settings.context.skills.stopSyncing.confirm.keep', { adjustToNumber: 1 }),
			),
			h('p', i18n.baseText('settings.context.skills.stopSyncing.confirm.updates')),
		]),
		i18n.baseText('settings.context.skills.stopSyncing.confirm.title', {
			interpolate: { name },
		}),
		{
			confirmButtonText: i18n.baseText('settings.context.skills.stopSyncing.action'),
			cancelButtonText: i18n.baseText('generic.cancel'),
		},
	);
	if (confirmed !== MODAL_CONFIRM) return;
	try {
		await skillsStore.stopSyncingSkill(skill.id);
	} catch (error) {
		showError(error, i18n.baseText('settings.context.skills.stopSyncing.error'));
		return;
	}
	onStopped?.();
	showMessage({
		title: i18n.baseText('settings.context.skills.stopSyncing.success', { interpolate: { name } }),
		type: 'success',
	});
	// The source counts one synced skill less, and may have none left.
	await Promise.all([load(), loadSources()]);
}

/** The sources that the user folded, kept in this browser, so the table opens as it was left. */
const collapsedSourceIds = useLocalStorage<string[]>(
	() => `n8n-skills-collapsed-sources:${usersStore.currentUserId ?? 'anonymous'}`,
	[],
	// A storage event must not change folds without fetching their server page.
	{ listenToStorageChanges: false },
);

/** The sources with a check that runs, so their rows show progress. */
const checkingSourceIds = ref<string[]>([]);
const reviewSource = ref<SkillSourceListItem | null>(null);
/** The source whose new skills the import dialog shows. */
const importSource = ref<SkillSourceListItem | null>(null);

function onReviewConnectedSource(source: SkillSourceListItem) {
	connectOpen.value = false;
	importSource.value = source;
}

async function onSourceUpdatesChanged() {
	await Promise.all([load(), loadSources()]);
}

const tableSources = computed(() => (skillSyncEnabled.value ? skillsStore.sources : undefined));

async function onSourceDeleted() {
	sourceToDelete.value = undefined;
	void loadCreators();
	await loadSources();
	await load();
}

async function onSourceCredentialReplaced() {
	sourceToReplaceCredential.value = undefined;
	await loadSources();
}

const { next: nextSourcesLoad } = useLatestFetch();
async function loadSources() {
	if (!skillSyncEnabled.value) return;
	const isLatest = nextSourcesLoad();
	const includeCatalogSkills = activeView.value === 'discover';
	catalogSourcesState.value = 'loading';
	try {
		const sources = await skillsStore.fetchSources(
			includeCatalogSkills ? { includeCatalogSkills: true } : undefined,
		);
		if (!sources || !isLatest()) return;
		if (includeCatalogSkills) catalogSourcesState.value = 'ready';
		// Forget folds of sources that are gone, so the list stays within what the API accepts.
		const known = new Set(sources.map(({ id }) => id));
		const kept = collapsedSourceIds.value.filter((id) => known.has(id));
		if (kept.length !== collapsedSourceIds.value.length) collapsedSourceIds.value = kept;
	} catch (error) {
		if ((await isSkillSyncTurnedOff()) || !isLatest()) return;
		if (includeCatalogSkills) catalogSourcesState.value = 'error';
		else showError(error, i18n.baseText('settings.context.skills.sources.error.load'));
	}
}

async function onToggleSource(sourceId: string) {
	const ids = new Set(collapsedSourceIds.value);
	if (ids.has(sourceId)) ids.delete(sourceId);
	else ids.add(sourceId);
	collapsedSourceIds.value = [...ids];
	await load();
}

/** Check for updates on a source: progress on its row, then a toast with the result. */
async function onCheckSource(source: SkillSourceListItem) {
	if (checkingSourceIds.value.includes(source.id)) return;
	checkingSourceIds.value = [...checkingSourceIds.value, source.id];
	let result;
	try {
		result = await skillsStore.checkSource(source.id);
	} catch (error) {
		const reason = error instanceof ResponseError ? error.meta?.reason : undefined;
		if (reason === 'rate_limited') {
			showMessage({
				title: i18n.baseText('settings.context.skills.sources.health.delayed'),
				message: i18n.baseText('settings.context.skills.sources.health.delayed.description'),
				type: 'info',
			});
			return;
		}
		const text =
			reason === 'credential_missing'
				? i18n.baseText('settings.context.skills.checkForUpdates.error.credentialMissing')
				: reason !== undefined
					? reasonText(reason)
					: undefined;
		showError(
			text ? new Error(text) : error,
			i18n.baseText('settings.context.skills.checkForUpdates.error'),
		);
		return;
	} finally {
		checkingSourceIds.value = checkingSourceIds.value.filter((id) => id !== source.id);
		await loadSources();
	}
	const { label, updatesFound, newSkillsFound = 0, throttled } = result;
	showMessage({
		title: throttled
			? i18n.baseText('settings.context.skills.checkForUpdates.throttled', {
					interpolate: { label },
				})
			: i18n.baseText('settings.context.skills.checkForUpdates.checked', {
					interpolate: { label },
				}),
		message: [
			updatesFound === 0 && newSkillsFound === 0
				? i18n.baseText('settings.context.skills.checkForUpdates.none')
				: updatesFound > 0
					? i18n.baseText('settings.context.skills.checkForUpdates.found', {
							interpolate: { count: updatesFound },
							adjustToNumber: updatesFound,
						})
					: '',
			newSkillsFound > 0
				? i18n.baseText('settings.context.skills.checkForUpdates.new', {
						interpolate: { count: newSkillsFound },
						adjustToNumber: newSkillsFound,
					})
				: '',
		]
			.filter(Boolean)
			.join(' '),
		type: 'success',
	});
}

async function onSourceMoved(sourceId: string) {
	movingSource.value = null;
	showMessage({
		title: i18n.baseText('settings.context.skills.moveSource.success'),
		type: 'success',
	});
	await onOpenSource(sourceId);
}

const { next: nextSourceFocus } = useLatestFetch();

async function onOpenSource(sourceId: string) {
	const isLatest = nextSourceFocus();
	connectOpen.value = false;
	await onViewChange('installed');
	if (!isLatest()) return;
	search.value = '';
	filters.value = { ...NO_FILTERS };
	collapsedSourceIds.value = collapsedSourceIds.value.filter((id) => id !== sourceId);
	await Promise.all([load(sourceId), loadSources()]);
	if (!isLatest()) return;
	await nextTick();
	if (!isLatest()) return;
	const row = document.getElementById(`skill-source-${sourceId}`);
	if (!row) {
		focusedSourceId.value = null;
		return;
	}
	focusedSourceId.value = sourceId;
	row.scrollIntoView({ block: 'center' });
	row.focus({ preventScroll: true });
}

async function goBack() {
	await router.push({ name: VIEWS.SETTINGS_CONTEXT });
}

// The flags can arrive after the page: with Skill Sync on, the list groups and the sources load.
watch([skillSyncEnabled, activeView], async ([enabled, view], [wasEnabled]) => {
	if (enabled !== wasEnabled) {
		if (!enabled) filters.value = { ...filters.value, sourceIds: [] };
		await Promise.all([load(), ...(enabled ? [loadSources()] : [])]);
	} else if (enabled && view === 'discover') {
		await loadSources();
	}
});

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.context.skills.title'));
	if (route.query.skillsFrom) {
		// Attribution belongs to this visit. A shared URL starts a new one.
		void router.replace({ query: { ...route.query, skillsFrom: undefined }, hash: route.hash });
	}
	await Promise.all([load(), loadSources(), projectsStore.getMyProjects().catch(() => undefined)]);
	initialLoadComplete.value = true;
	// Once for the visit, not once for each page. A failed load reports nothing, so a zero
	// here is an empty list and never a broken one.
	if (!loadFailed.value && (activeView.value === 'discover' || showRecommendedSkills.value)) {
		const trackView =
			activeView.value === 'discover' ? skillTelemetry.trackDiscover : skillTelemetry.track;
		trackView(TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILLS, {
			...skillTelemetry.context,
			count: skillsStore.count,
			view: catalogDetailOpen.value ? 'detail' : activeView.value,
		});
	} else if (!loadFailed.value) {
		telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILLS, { count: skillsStore.count });
	}
	// Deep links: one skill to open, or a new one to start. The skill may be on another
	// page, so it is read by id rather than from the list.
	if (route.query.catalogSkill || route.query.view === 'discover') return;
	const { skillId, create, sourceId } = route.query;
	if (typeof skillId === 'string') {
		await openEditModal({ id: skillId });
	} else if (typeof sourceId === 'string' && validateUuid(sourceId) && skillSyncEnabled.value) {
		// The API refuses a malformed id, which would fail the whole list.
		await onOpenSource(sourceId);
	} else if (create === 'true') {
		openCreateModal(
			{},
			undefined,
			skillTelemetry.context.navigation_source === 'assistant_menu'
				? skillTelemetry.startAdding('assistant_menu')
				: undefined,
		);
	}
});
</script>

<template>
	<N8nSettingsLayout
		:class="$style.layout"
		:full-width="!catalogDetailOpen"
		:show-back="!catalogDetailOpen"
		:back-label="i18n.baseText('settings.context.skills.back')"
		data-test-id="settings-skills-view"
		@back="goBack"
	>
		<N8nSettingsPageHeader
			v-if="!catalogDetailOpen"
			:title="i18n.baseText('settings.context.skills.title')"
			:description="i18n.baseText('settings.context.skills.description')"
			:show-docs-link="false"
		>
			<template v-if="settingsStore.isEnterprisePlan" #titleTrailing>
				<N8nEnterpriseReadinessBadge
					size="xsmall"
					data-test-id="skills-enterprise-readiness-badge"
				/>
			</template>
		</N8nSettingsPageHeader>

		<N8nTabs
			v-if="catalogEnabled && !catalogDetailOpen"
			:model-value="activeView"
			@update:model-value="onViewChange"
			:class="$style.tabs"
			:options="viewTabs"
			show-border
			data-test-id="skills-view-tabs"
		/>
		<div
			v-if="activeView === 'installed' && (!showRecommendedEmptyState || canManageSkillSync)"
			:class="$style.toolbar"
		>
			<N8nInput
				v-if="!showRecommendedEmptyState"
				v-model="search"
				:class="$style.search"
				size="medium"
				:placeholder="
					i18n.baseText(
						skillSyncEnabled
							? 'settings.context.skills.search.withSourcesPlaceholder'
							: 'settings.context.skills.search.placeholder',
					)
				"
				clearable
				data-test-id="skills-search"
				@update:model-value="onSearch"
			>
				<template #prefix>
					<N8nIcon icon="search" />
				</template>
			</N8nInput>
			<ResourceFiltersDropdown
				v-if="!showRecommendedEmptyState"
				:model-value="filters"
				:keys="FILTER_KEYS"
				:reset="resetFilters"
				:shareable="false"
				just-icon
			>
				<div :class="$style.filter">
					<N8nInputLabel
						:label="i18n.baseText('settings.context.skills.filter.scope')"
						:bold="false"
						size="small"
						color="text-base"
					/>
					<N8nSelect2
						:model-value="filters.scope || undefined"
						size="medium"
						clearable
						:placeholder="i18n.baseText('settings.context.skills.filter.all')"
						:items="scopeFilterOptions"
						data-test-id="skills-filter-scope"
						@update:model-value="setFilter('scope', $event)"
					/>
				</div>
				<div :class="$style.filter">
					<N8nInputLabel
						:label="i18n.baseText('settings.context.skills.filter.agentLabel')"
						:bold="false"
						size="small"
						color="text-base"
					/>
					<N8nCombobox
						:model-value="filters.agentId || undefined"
						size="medium"
						clearable
						ignore-filter
						:loading="agentsLoading"
						:placeholder="i18n.baseText('settings.context.skills.filter.anyAgent')"
						:items="agentItems"
						data-test-id="skills-filter-agent"
						@update:model-value="onAgentFilter"
						@update:search-term="onAgentSearch"
					/>
				</div>
				<div :class="$style.filter">
					<N8nInputLabel
						:label="i18n.baseText('settings.context.skills.filter.createdBy')"
						:bold="false"
						size="small"
						color="text-base"
					/>
					<N8nCombobox
						:model-value="filters.createdById || undefined"
						size="medium"
						clearable
						:placeholder="i18n.baseText('settings.context.skills.filter.anyone')"
						:items="creatorItems"
						data-test-id="skills-filter-created-by"
						@update:model-value="setFilter('createdById', $event)"
					/>
				</div>
				<div v-if="skillSyncEnabled" :class="$style.filter">
					<N8nInputLabel
						:label="i18n.baseText('settings.context.skills.filter.source')"
						:bold="false"
						size="small"
						color="text-base"
					/>
					<N8nCombobox
						:model-value="filters.sourceIds"
						size="medium"
						multiple
						clearable
						:placeholder="i18n.baseText('settings.context.skills.filter.allSources')"
						:items="sourceFilterOptions"
						data-test-id="skills-filter-source"
						@update:model-value="onSourceFilter"
					/>
				</div>
			</ResourceFiltersDropdown>
			<span :class="$style.spacer" />
			<N8nPopover
				v-if="canManageSkillSync"
				align="end"
				width="calc(var(--spacing--5xl) + var(--spacing--3xl))"
			>
				<template #trigger>
					<span>
						<N8nTooltip>
							<template #content>
								{{ i18n.baseText('settings.context.skills.settings') }}
							</template>
							<N8nButton
								variant="outline"
								icon="settings"
								icon-only
								size="medium"
								:aria-label="i18n.baseText('settings.context.skills.settings')"
								data-test-id="skill-sync-settings-button"
							/>
						</N8nTooltip>
					</span>
				</template>
				<template #content>
					<div :class="$style.skillSync" data-test-id="skill-sync-settings">
						<div :class="$style.skillSyncHeader">
							<N8nText bold size="medium" color="text-dark">
								{{ i18n.baseText('settings.context.skills.skillSync.label') }}
							</N8nText>
							<N8nSwitch
								size="small"
								:model-value="skillSyncEnabled"
								:disabled="skillSyncSaving || skillSyncManagedByEnv"
								:aria-label="i18n.baseText('settings.context.skills.skillSync.label')"
								data-test-id="skill-sync-enable-toggle"
								@update:model-value="onSkillSyncEnabledChange"
							/>
						</div>
						<N8nText size="small" color="text-light">
							{{
								skillSyncManagedByEnv
									? i18n.baseText('settings.context.skills.skillSync.managedByEnv')
									: i18n.baseText('settings.context.skills.skillSync.description')
							}}
						</N8nText>
					</div>
				</template>
			</N8nPopover>
			<N8nActionDropdown
				v-if="!showRecommendedEmptyState && scopeOptions.length > 0"
				:items="createMenuItems"
				placement="bottom-end"
				data-test-id="skills-create-menu"
				@select="onCreateMenuSelect"
			>
				<template #activator>
					<N8nButton data-test-id="skills-create-menu-button">
						{{ i18n.baseText('settings.context.skills.actions.createMenu') }}
						<N8nIcon icon="chevron-down" size="small" />
					</N8nButton>
				</template>
			</N8nActionDropdown>
		</div>
		<div
			v-if="showRecommendedEmptyState"
			:class="$style.empty"
			data-test-id="skills-recommended-empty-state"
		>
			<N8nText tag="h2" step="md" bold>
				{{ i18n.baseText('experiments.recommendedSkills.empty.title') }}
			</N8nText>
			<N8nText color="text-light">
				{{ i18n.baseText('experiments.recommendedSkills.description') }}
			</N8nText>
			<RecommendedSkillCards
				:class="$style.recommended"
				entry-point="empty_state"
				@select="onRecommendedSkillSelect('empty_state', $event)"
			/>
			<N8nActionDropdown
				:items="emptyStateCreateMenuItems"
				placement="bottom"
				data-test-id="skills-empty-create-menu"
				@select="onCreateMenuSelect"
			>
				<template #activator>
					<N8nButton data-test-id="skills-empty-create-button">
						{{ i18n.baseText('settings.context.skills.actions.createMenu') }}
						<N8nIcon icon="chevron-down" size="small" />
					</N8nButton>
				</template>
			</N8nActionDropdown>
		</div>

		<SkillsTable
			v-if="activeView === 'installed' && !showRecommendedEmptyState"
			v-model:table-options="tableOptions"
			:skills="skillsStore.skills"
			:items-length="skillsStore.count"
			:page-count="skillsStore.pageCount"
			:loading="showLoading"
			:show-empty="emptyState !== 'none' && skillsStore.collapsedSources.length === 0"
			:show-assistant-availability="assistantSkillsEnabled"
			:show-mcp-availability="mcpSkillsEnabled"
			:sources="tableSources"
			:collapsed-source-ids="collapsedSourceIds"
			:collapsed-sources="skillsStore.collapsedSources"
			:source-ranges="skillsStore.sourceRanges"
			:checking-source-ids="checkingSourceIds"
			:focused-source-id="focusedSourceId"
			@open="openEditModal($event)"
			@timeline="openEditModal($event, 'versions')"
			@download="onDownload"
			@move="openMoveDialog"
			@toggle-source="onToggleSource"
			@check-source="onCheckSource"
			@move-source="movingSource = $event"
			@review-source="reviewSource = $event"
			@import-new-skills="importSource = $event"
			@delete-source="sourceToDelete = $event"
			@replace-credential="sourceToReplaceCredential = $event"
			@stop-syncing="onStopSyncing($event)"
			@delete="onDelete"
			@clear-focused-source="focusedSourceId = null"
			@update:options="onOptionsUpdate"
		>
			<template #empty>
				<div
					v-if="emptyState === 'noResults'"
					:class="$style.empty"
					data-test-id="skills-no-results"
				>
					<N8nText color="text-light">
						{{ i18n.baseText('settings.context.skills.search.noResults') }}
					</N8nText>
				</div>
				<div v-else :class="$style.empty" data-test-id="skills-empty-state">
					<N8nText tag="h2" step="md" bold>
						{{ i18n.baseText('settings.context.skills.empty.title') }}
					</N8nText>
					<N8nText color="text-light">
						{{ i18n.baseText('settings.context.skills.empty.description') }}
					</N8nText>
					<N8nActionDropdown
						v-if="scopeOptions.length > 0"
						:items="createMenuItems"
						placement="bottom"
						data-test-id="skills-empty-create-menu"
						@select="onCreateMenuSelect"
					>
						<template #activator>
							<N8nButton data-test-id="skills-empty-create-button">
								{{ i18n.baseText('settings.context.skills.actions.createMenu') }}
								<N8nIcon icon="chevron-down" size="small" />
							</N8nButton>
						</template>
					</N8nActionDropdown>
				</div>
			</template>
		</SkillsTable>
		<N8nCallout
			v-if="catalogEnabled && activeView === 'discover' && catalogSourcesState === 'error'"
			theme="warning"
			role="status"
		>
			{{ i18n.baseText('settings.context.skills.catalog.scopesError') }}
			<N8nButton variant="ghost" :label="i18n.baseText('generic.retry')" @click="loadSources" />
		</N8nCallout>
		<SkillCatalog
			v-if="catalogEnabled && activeView === 'discover'"
			:loading="uploadBusy"
			:project-id="catalogTargets[0]"
			:can-add="catalogScopeOptions.length > 0"
			:sources="catalogSourcesState === 'ready' ? skillsStore.sources : undefined"
			:telemetry-context="skillTelemetry.context"
			@select="onCatalogSelect"
			@open-installed="openEditModal({ id: $event })"
		/>

		<SkillMoveDialog
			v-if="movingSkill"
			:open="true"
			:name="movingSkill.detail.name"
			:current-scope="movingSkill.currentScope"
			:scope-options="movingSkill.destinations"
			:used-by="movingSkill.detail.usedBy"
			:blocked-reasons="movingSkill.blockedReasons"
			:moving="skillMoveBusy"
			@update:open="!$event && !skillMoveBusy && (movingSkill = null)"
			@confirm="onSkillMoveConfirm"
		/>
		<SkillSourceMoveDialog
			v-if="skillSyncEnabled && movingSource"
			:open="true"
			:source="movingSource"
			:scope-options="scopeOptions"
			@update:open="!$event && (movingSource = null)"
			@moved="onSourceMoved"
		/>
		<SkillSourceUpdatesDialog
			v-if="skillSyncEnabled && reviewSource"
			:source="reviewSource"
			@close="reviewSource = null"
			@changed="onSourceUpdatesChanged"
		/>
		<SkillSourceUpdatesDialog
			v-if="skillSyncEnabled && importSource"
			:source="importSource"
			mode="new"
			@close="importSource = null"
			@changed="onSourceUpdatesChanged"
		/>
		<RecommendedSkillsDialog
			v-if="showRecommendedSkills"
			v-model:open="recommendedOpen"
			@select="onRecommendedSkillSelect('create_menu', $event)"
		/>
		<SkillSourceConnectDialog
			v-if="skillSyncEnabled"
			v-model:open="connectOpen"
			:scope-options="catalogPreset ? catalogScopeOptions : scopeOptions"
			:preset="catalogPreset"
			:telemetry-context="connectTelemetry"
			@connected="onSourceConnected"
			@open-source="onOpenSource"
			@review-source="onReviewConnectedSource"
		/>
		<N8nAlertDialog
			:open="pendingDelete !== null"
			:title="
				i18n.baseText('settings.context.skills.delete.confirm.title', {
					interpolate: { name: pendingDelete?.skill.name ?? '' },
				})
			"
			:description="i18n.baseText('settings.context.skills.delete.confirm.message')"
			:action-label="i18n.baseText('settings.context.skills.delete.confirm.button')"
			:cancel-label="i18n.baseText('settings.context.skills.delete.cancel')"
			action-variant="destructive"
			size="medium"
			stacked
			data-test-id="skill-delete-dialog"
			@action="confirmDelete"
			@update:open="(open: boolean) => !open && (pendingDelete = null)"
		>
			<template v-if="pendingDelete?.source || pendingDelete?.usageNotice" #default>
				<div :class="$style.confirmation">
					<N8nCheckbox
						v-if="pendingDelete?.source"
						v-model="removeSourceOnDelete"
						:label="
							i18n.baseText('settings.context.skills.delete.removeSource', {
								interpolate: { source: pendingDelete.source.label },
							})
						"
					/>
					<DeleteUsageNotice />
				</div>
			</template>
		</N8nAlertDialog>
		<SkillSourceDeleteDialog
			v-if="skillSyncEnabled && sourceToDelete"
			:source="sourceToDelete"
			@close="sourceToDelete = undefined"
			@deleted="onSourceDeleted"
		/>
		<SkillSourceCredentialDialog
			v-if="skillSyncEnabled && sourceToReplaceCredential"
			:key="sourceToReplaceCredential.id"
			:source="sourceToReplaceCredential"
			@close="sourceToReplaceCredential = undefined"
			@replaced="onSourceCredentialReplaced"
		/>
		<input
			ref="skillFolderInput"
			type="file"
			webkitdirectory
			multiple
			hidden
			tabindex="-1"
			data-test-id="skills-upload-folder-input"
			@change="onSkillFilesPicked"
		/>
		<input
			ref="skillFileInput"
			type="file"
			accept=".md,text/markdown"
			hidden
			tabindex="-1"
			data-test-id="skills-upload-file-input"
			@change="onSkillFilesPicked"
		/>
		<input
			ref="skillZipInput"
			type="file"
			accept=".zip,application/zip"
			hidden
			tabindex="-1"
			data-test-id="skills-upload-zip-input"
			@change="onSkillZipPicked"
		/>
		<SkillZipImportDialog
			v-if="zipImport"
			:skills="zipImport.skills"
			:scope-options="scopeOptions"
			:telemetry="zipImport.telemetry"
			@close="zipImport = undefined"
			@imported="onZipSkillsImported"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.confirmation {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

/* The settings shell insets the page; the header is pulled to the table's left edge. */
.layout {
	padding: 0;

	header {
		margin-inline: 0 auto;
	}

	header + .tabs {
		margin-block-start: var(--spacing--lg);
	}
}

.toolbar {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	width: 100%;
}

.spacer {
	flex: 1;
}

.search {
	max-width: 20rem;
}

.skillSync {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding: var(--spacing--sm);
}

.skillSyncHeader {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.filter {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);

	& + & {
		margin-top: var(--spacing--sm);
	}
}

.empty {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--2xl) var(--spacing--md);
	text-align: center;
}

// Wide enough to keep the "Based on" source of each card on one line.
.recommended {
	max-width: 58rem;
	margin: var(--spacing--xs) 0;
}
</style>
