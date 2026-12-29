<script setup lang="ts">
import {
	N8nDropdownMenu,
	N8nButton,
	N8nIcon,
	N8nIconButton,
	N8nSpinner,
	N8nText,
	N8nTooltip,
	type DropdownMenuExposed,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useDebounceFn, useElementSize } from '@vueuse/core';
import type { INodeTypeDescription } from 'n8n-workflow';
import {
	computed,
	nextTick,
	onBeforeUnmount,
	ref,
	shallowRef,
	useTemplateRef,
	watch,
	watchPostEffect,
	type ComponentPublicInstance,
} from 'vue';

import { DEBOUNCE_TIME } from '@/app/constants';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { getDebounceTime } from '@n8n/composables/useDebounce';

import AssistantMentionBreadcrumbs from './AssistantMentionBreadcrumbs.vue';
import type {
	AssistantMentionItem,
	AssistantMentionPickerOpenMetrics,
	AssistantMentionPickMetrics,
	AssistantMentionSelection,
	WorkflowArtifactReference,
} from './assistantAtMentions.types';
import { useArtifactMentionIndex } from './composables/useArtifactMentionIndex';
import {
	createAgentMentionSourceProvider,
	createArtifactMentionSourceProvider,
	createWorkflowMentionSourceProvider,
	useAssistantMentionSources,
} from './composables/useAssistantMentionSources';
import { buildMentionAttachment } from './utils/buildMentionAttachment';
import type { GatewayActionChip } from '@/features/ai/instanceAi/gatewayActionsOffer';

/** A mention row holds `item`; a Gateway credits action row holds `gatewayAction`. */
interface MentionMenuData {
	item?: AssistantMentionItem;
	gatewayAction?: GatewayActionChip;
	nodeType?: INodeTypeDescription | null;
}

const RETRY_ITEM_PREFIX = 'retry:';
const RETRY_SOURCES_ITEM_ID = 'retry-sources';
const ERROR_ITEM_PREFIX = 'error:';
const LOADING_ITEM_PREFIX = 'loading:';
const GATEWAY_SECTION_ID = 'gateway-credits';
const GATEWAY_ACTION_ITEM_PREFIX = 'gateway-action:';

type MentionMenuItem = DropdownMenuItemProps<string, MentionMenuData>;

const props = withDefaults(
	defineProps<{
		modelValue: boolean;
		query: string;
		projectId?: string;
		artifacts?: readonly WorkflowArtifactReference[];
		activeWorkflowId?: string;
		excludedKeys?: readonly string[];
		excludedWorkflowIds?: readonly string[];
		inputElement?: HTMLElement | null;
		/** The element the menu opens over, at its width, or a place such as the typed `@`. */
		reference?: HTMLElement | { getBoundingClientRect: () => DOMRect } | null;
		disabled?: boolean;
		/** Gateway credits actions to offer, after the resources of the instance. */
		gatewayActions?: readonly GatewayActionChip[];
	}>(),
	{
		projectId: undefined,
		artifacts: () => [],
		activeWorkflowId: undefined,
		excludedKeys: () => [],
		excludedWorkflowIds: () => [],
		inputElement: null,
		reference: null,
		disabled: false,
		gatewayActions: () => [],
	},
);

const emit = defineEmits<{
	'update:modelValue': [open: boolean];
	select: [selection: AssistantMentionSelection];
	/**
	 * The "No results" state stayed on screen for this search query until it
	 * settled, or the picker closed on it. Once per distinct query per open.
	 */
	'empty-search': [query: string];
	'select-gateway-action': [action: GatewayActionChip, metrics: AssistantMentionPickMetrics];
}>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();
const settingsStore = useSettingsStore();
// Read once: the providers are fixed for the life of the picker.
const includesAgents = settingsStore.isAgentsEnabled;
const dropdownRef = ref<DropdownMenuExposed>();
const loadingState = useTemplateRef<HTMLElement>('loadingState');
const referenceElement = computed(() =>
	props.reference instanceof HTMLElement ? props.reference : null,
);
const triggerButton = useTemplateRef<ComponentPublicInstance>('triggerButton');

function currentAnchor(): Element | { getBoundingClientRect: () => DOMRect } | undefined {
	if (props.reference) return props.reference;
	const button: unknown = triggerButton.value?.$el;
	return button instanceof Element ? button : undefined;
}

/**
 * reka-ui forwards a menu prop only when the first render set it, so a reference that
 * arrives later is lost. The menu always gets this anchor instead. It follows the
 * `reference` while there is one, for example the typed `@`, and else the button.
 */
const menuAnchor = {
	getBoundingClientRect: () => currentAnchor()?.getBoundingClientRect() ?? new DOMRect(),
	get contextElement(): Element | undefined {
		const anchor = currentAnchor();
		if (anchor instanceof Element) return anchor;
		return anchor && 'contextElement' in anchor && anchor.contextElement instanceof Element
			? anchor.contextElement
			: undefined;
	},
};
const { width: referenceWidth } = useElementSize(referenceElement);
const menuWidth = computed(() =>
	referenceWidth.value > 0 ? `${referenceWidth.value}px` : undefined,
);
const excludedKeys = computed(() => new Set(props.excludedKeys));
const artifactIndex = useArtifactMentionIndex({
	artifacts: () => props.artifacts,
	activeWorkflowId: () => props.activeWorkflowId,
});
const artifactProvider = createArtifactMentionSourceProvider({
	artifacts: () => props.artifacts,
	artifactIndex,
	excludedKeys,
});
const workflowProvider = createWorkflowMentionSourceProvider({
	projectId: () => props.projectId,
	artifactWorkflowIds: () => props.artifacts.map(({ id }) => id),
	excludedWorkflowIds: () => props.excludedWorkflowIds,
});
const sources = useAssistantMentionSources(
	[
		artifactProvider,
		workflowProvider,
		...(includesAgents
			? [createAgentMentionSourceProvider({ projectId: () => props.projectId })]
			: []),
	],
	{ excludedKeys },
);
const searchPending = ref(false);
let highlightedForCurrentOpen = false;
let submenuOpenCount = 0;

function nodeCountOf(item: AssistantMentionItem): number | undefined {
	return item.kind === 'agent' ? undefined : item.nodeCount;
}

function isMenuItem(item: MentionMenuItem | undefined): item is MentionMenuItem {
	return item !== undefined;
}

function toMenuItem(item: AssistantMentionItem, searchMode: boolean): MentionMenuItem | undefined {
	const isExcluded = excludedKeys.value.has(item.key);
	let children = item.children?.map((child) => toMenuItem(child, false)).filter(isMenuItem);
	if (isExcluded && children?.length === 0) return undefined;
	if (isExcluded && !item.hasChildren) return undefined;
	if (item.hasChildren && !children && item.kind !== 'agent') {
		const indexEntry = artifactIndex.getEntry(item.workflowId);
		children =
			indexEntry?.status === 'error'
				? [
						{
							id: `${ERROR_ITEM_PREFIX}${item.workflowId}`,
							label: i18n.baseText('instanceAi.mentions.loadError'),
							disabled: true,
						},
						{
							id: `${RETRY_ITEM_PREFIX}${item.workflowId}`,
							label: i18n.baseText('generic.retry'),
							keepOpen: true,
						},
					]
				: [
						{
							id: `${LOADING_ITEM_PREFIX}${item.workflowId}`,
							label: i18n.baseText('instanceAi.mentions.loadingWorkflowContents'),
							disabled: true,
						},
					];
	}
	return {
		id: item.key,
		label: searchMode ? item.breadcrumbs.join(' > ') : item.label,
		data: {
			item,
			...(item.kind === 'node' && item.nodeTypeName
				? {
						nodeType: nodeTypesStore.getNodeType(item.nodeTypeName, item.nodeTypeVersion),
					}
				: {}),
		},
		selectable: item.hasChildren && !isExcluded ? true : undefined,
		children,
	};
}

function sourceErrorItems(errorItemId: string, divided: boolean): MentionMenuItem[] {
	return [
		{
			id: errorItemId,
			label: i18n.baseText('instanceAi.mentions.loadError'),
			disabled: true,
			divided,
		},
		{
			id: RETRY_SOURCES_ITEM_ID,
			label: i18n.baseText('generic.retry'),
			keepOpen: true,
		},
	];
}

const gatewayCreditsLabel = i18n.baseText('instanceAi.mentions.gatewayActions');

function toGatewayActionMenuItem(action: GatewayActionChip, searchMode: boolean): MentionMenuItem {
	return {
		id: `${GATEWAY_ACTION_ITEM_PREFIX}${action.slug}`,
		label: searchMode ? `${gatewayCreditsLabel} > ${action.title}` : action.title,
		data: { gatewayAction: action, nodeType: nodeTypesStore.getNodeType(action.nodeTypeName) },
		hoverTooltip: action.description,
	};
}

/**
 * The title or a tag (with `-` read as a space) contains the query. Not the section
 * name: every action shares it, so a short query would list them all.
 */
function matchesGatewayActionQuery(action: GatewayActionChip, query: string): boolean {
	const needle = query.toLowerCase();
	return [action.title, ...action.tags.map((tag) => tag.split('-').join(' '))]
		.map((text) => text.toLowerCase())
		.some((text) => text.includes(needle));
}

/** The other rows are still loading and none has arrived yet. */
const isSourcesLoading = computed(
	() =>
		(props.query.trim()
			? sources.searchResults.value.length === 0
			: !sources.browseSections.value.some((section) => section.items.length > 0)) &&
		(searchPending.value || sources.isBrowsing.value || sources.isSearching.value),
);

/** Browse: one section row with the actions as its sub-menu. Search: the matching actions. */
const gatewayMenuItems = computed<MentionMenuItem[]>(() => {
	// Keep the spinner until mentions can take the initial keyboard highlight.
	if (props.gatewayActions.length === 0 || isSourcesLoading.value) return [];
	const query = props.query.trim();
	if (query) {
		return props.gatewayActions
			.filter((action) => matchesGatewayActionQuery(action, query))
			.map((action) => toGatewayActionMenuItem(action, true));
	}
	return [
		{
			id: GATEWAY_SECTION_ID,
			label: gatewayCreditsLabel,
			children: props.gatewayActions.map((action) => toGatewayActionMenuItem(action, false)),
		},
	];
});

const mentionMenuItems = computed<MentionMenuItem[]>(() => {
	if (props.query.trim()) {
		const results = sources.searchResults.value
			.map((item) => toMenuItem(item, true))
			.filter(isMenuItem);
		if (results.length === 0 || sources.providerErrors.value.size === 0) return results;
		return [...results, ...sourceErrorItems('state:search-error', true)];
	}

	const sections = sources.browseSections.value.map((section) => ({
		...section,
		hadItems: section.items.length > 0,
		items: section.items.map((item) => toMenuItem(item, false)).filter(isMenuItem),
	}));
	const hasItems = sections.some((section) => section.items.length > 0);
	if (!hasItems && sources.providerErrors.value.size > 0) return [];

	return sections.flatMap((section) => {
		if (section.items.length === 0) {
			const failedToLoadWorkflows =
				section.id === 'workflows' &&
				!section.hadItems &&
				!sources.isBrowsing.value &&
				sources.providerErrors.value.has('workflows');
			if (!failedToLoadWorkflows) return [];
			return sourceErrorItems('state:workflows-error', false);
		}
		return section.items;
	});
});

/**
 * The menu shows the load error itself only while it is empty. The Gateway
 * credits section keeps it from being empty, so the error then needs rows.
 */
const sourcesErrorMenuItems = computed<MentionMenuItem[]>(() => {
	if (gatewayMenuItems.value.length === 0) return [];
	if (mentionMenuItems.value.length > 0 || sources.providerErrors.value.size === 0) return [];
	return sourceErrorItems(props.query.trim() ? 'state:search-error' : 'state:sources-error', true);
});

/**
 * The menu shows its empty state only while it is empty, and the Gateway credits
 * section keeps it from being empty, so this state needs a row.
 */
const sourcesEmptyMenuItems = computed<MentionMenuItem[]>(() => {
	if (props.query.trim() || gatewayMenuItems.value.length === 0) return [];
	if (mentionMenuItems.value.length > 0 || sources.providerErrors.value.size > 0) return [];
	return [{ id: 'state:sources-empty', label: emptyText.value, disabled: true }];
});

const sourceItems = computed<MentionMenuItem[]>(() => [
	...mentionMenuItems.value,
	...sourcesEmptyMenuItems.value,
	...gatewayMenuItems.value,
	...sourcesErrorMenuItems.value,
]);

// The sources clear their results before each search. Keep the last rendered list while they load.
const previousResults = shallowRef<{ items: MentionMenuItem[]; query: string }>();
const menuItems = computed(() =>
	isSourcesLoading.value ? (previousResults.value?.items ?? []) : sourceItems.value,
);
const menuQuery = computed(() =>
	isSourcesLoading.value ? (previousResults.value?.query ?? '') : props.query.trim(),
);
watchPostEffect(() => {
	if (!props.modelValue) previousResults.value = undefined;
	else if (!isSourcesLoading.value) {
		previousResults.value = { items: sourceItems.value, query: props.query.trim() };
	}
});

const emptyText = computed(() => {
	if (props.query.trim()) return i18n.baseText('instanceAi.mentions.noResults');
	return i18n.baseText(
		includesAgents
			? 'instanceAi.mentions.noRecentWorkflowsOrAgents'
			: 'instanceAi.mentions.noRecentWorkflows',
	);
});
const buttonLabel = computed(() =>
	i18n.baseText(
		includesAgents
			? 'instanceAi.mentions.buttonLabelWithAgents'
			: 'instanceAi.mentions.buttonLabel',
	),
);
const searchPlaceholder = computed(() =>
	i18n.baseText(
		includesAgents
			? 'instanceAi.mentions.searchPlaceholderWithAgents'
			: 'instanceAi.mentions.searchPlaceholder',
	),
);

function getResultPosition(itemId: string): number | undefined {
	function find(items: MentionMenuItem[]): number | undefined {
		let position = 0;
		for (const item of items) {
			if (item.data) position++;
			if (item.id === itemId && item.data) return position;
			const childPosition = item.children ? find(item.children) : undefined;
			if (childPosition !== undefined) return childPosition;
		}
		return undefined;
	}

	return find(menuItems.value);
}

function pickMetrics(resultPosition: number): AssistantMentionPickMetrics {
	const query = menuQuery.value;
	return { mode: query ? 'search' : 'browse', resultPosition, queryLength: query.length };
}

const itemsById = computed(() => {
	const items = new Map<string, AssistantMentionItem>();
	const visit = (menuItemsToVisit: MentionMenuItem[]) => {
		for (const menuItem of menuItemsToVisit) {
			if (menuItem.data?.item) items.set(menuItem.id, menuItem.data.item);
			if (menuItem.children) visit(menuItem.children);
		}
	};
	visit(menuItems.value);
	return items;
});

const runSearch = useDebounceFn(async (query: string) => {
	if (!props.modelValue || query !== props.query.trim()) return;
	try {
		await sources.search(query);
	} finally {
		if (query === props.query.trim()) searchPending.value = false;
	}
}, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

watch(
	() => props.modelValue,
	(open) => {
		if (open) {
			void Promise.resolve(nodeTypesStore.loadNodeTypesIfNotLoaded()).catch(() => undefined);
		}
	},
	{ immediate: true },
);

watch(
	[() => props.modelValue, () => props.query],
	([open, query], [wasOpen]) => {
		if (!open) {
			searchPending.value = false;
			return;
		}
		if (wasOpen) dropdownRef.value?.resetNavigation();
		highlightedForCurrentOpen = false;
		const normalizedQuery = query.trim();
		if (normalizedQuery) {
			searchPending.value = true;
			sources.clearSearchResults();
			void runSearch(normalizedQuery);
		} else {
			searchPending.value = false;
			void sources.browse();
			void artifactIndex.loadAll();
		}
	},
	{ immediate: true },
);

watch(
	() => props.modelValue,
	(open) => {
		highlightedForCurrentOpen = false;
		if (open) submenuOpenCount = 0;
		if (open && menuItems.value.length > 0) {
			highlightedForCurrentOpen = true;
			void nextTick(() => dropdownRef.value?.highlightFirstItem());
		}
	},
);

// "No results" is on screen: a finished search with nothing to pick. A source
// error shows its own state instead and is not the resource being missing.
const isEmptySearchShown = computed(
	() =>
		props.modelValue &&
		props.query.trim().length > 0 &&
		!isSourcesLoading.value &&
		menuItems.value.length === 0 &&
		sources.providerErrors.value.size === 0,
);
const reportedEmptyQueries = new Set<string>();
let pendingEmptyQuery: string | undefined;
let emptySearchTimer: ReturnType<typeof setTimeout> | undefined;

function reportEmptySearch(query: string): void {
	if (reportedEmptyQueries.has(query)) return;
	reportedEmptyQueries.add(query);
	emit('empty-search', query);
}

function clearPendingEmptySearch(): void {
	if (emptySearchTimer !== undefined) clearTimeout(emptySearchTimer);
	emptySearchTimer = undefined;
	pendingEmptyQuery = undefined;
}

/** Report an empty state the user is leaving before it settled: they still saw it. */
function flushEmptySearch(): void {
	if (pendingEmptyQuery !== undefined) reportEmptySearch(pendingEmptyQuery);
	clearPendingEmptySearch();
}

// Every keystroke re-runs the search, so the empty state flickers through the
// prefixes of what the user types. Only a query that stays empty for the settle
// time counts, and a distinct query counts once per open.
watch(
	[() => props.modelValue, isEmptySearchShown, () => props.query.trim()],
	([open, shown, query]) => {
		if (!open) {
			flushEmptySearch();
			reportedEmptyQueries.clear();
			return;
		}
		clearPendingEmptySearch();
		if (!shown) return;
		pendingEmptyQuery = query;
		emptySearchTimer = setTimeout(() => {
			emptySearchTimer = undefined;
			pendingEmptyQuery = undefined;
			reportEmptySearch(query);
		}, getDebounceTime(DEBOUNCE_TIME.TELEMETRY.TRACK));
	},
);
onBeforeUnmount(flushEmptySearch);
watch(menuItems, (items) => {
	if (!props.modelValue || highlightedForCurrentOpen || items.length === 0) return;
	highlightedForCurrentOpen = true;
	void nextTick(() => dropdownRef.value?.highlightFirstItem());
});

function handleSelect(itemId: string): void {
	if (itemId === RETRY_SOURCES_ITEM_ID) {
		retrySources();
		return;
	}
	if (itemId.startsWith(RETRY_ITEM_PREFIX)) {
		void artifactIndex.retry(itemId.slice(RETRY_ITEM_PREFIX.length));
		return;
	}
	if (itemId.startsWith(GATEWAY_ACTION_ITEM_PREFIX)) {
		const slug = itemId.slice(GATEWAY_ACTION_ITEM_PREFIX.length);
		const action = props.gatewayActions.find((candidate) => candidate.slug === slug);
		const resultPosition = getResultPosition(itemId);
		if (action && resultPosition !== undefined) {
			emit('select-gateway-action', action, pickMetrics(resultPosition));
		}
		return;
	}
	const item = itemsById.value.get(itemId);
	if (!item) return;
	const selection = buildMentionAttachment(
		item,
		item.kind === 'agent' ? undefined : artifactIndex.getIndex(item.workflowId),
	);
	if (selection) {
		const resultPosition = getResultPosition(itemId);
		emit('select', {
			...selection,
			...(resultPosition !== undefined ? { telemetry: pickMetrics(resultPosition) } : {}),
		});
	}
}

function retrySources(): void {
	if (props.query.trim()) {
		void sources.search(props.query);
	} else {
		void sources.browse();
	}
}

function handleSubmenuToggle(itemId: string, open: boolean): void {
	if (!open) return;
	submenuOpenCount++;
	const item = itemsById.value.get(itemId);
	if (!item || item.kind !== 'workflow') return;
	if (artifactIndex.getEntry(item.workflowId)?.status === 'error') {
		void artifactIndex.retry(item.workflowId);
	} else {
		void artifactIndex.load(item.workflowId);
	}
}

function handleExternalKeydown(event: KeyboardEvent): boolean {
	return dropdownRef.value?.handleExternalKeydown(event) ?? false;
}

/**
 * Snapshot of the list for the dismissal telemetry. Read synchronously while the
 * host closes the menu, so it still sees the query and rows the user looked at.
 * Rows sharing a visible label are what the user could not tell apart.
 */
function getOpenMetrics(): AssistantMentionPickerOpenMetrics {
	const rows = loadingState.value ? [] : menuItems.value.filter((item) => item.data !== undefined);
	const labelCounts = new Map<string, number>();
	for (const row of rows) labelCounts.set(row.label, (labelCounts.get(row.label) ?? 0) + 1);
	const query = props.query.trim();
	return {
		mode: query ? 'search' : 'browse',
		queryLength: query.length,
		resultCount: rows.length,
		ambiguousResultCount: rows.filter((row) => (labelCounts.get(row.label) ?? 0) > 1).length,
		submenuOpenCount,
	};
}

defineExpose({ handleExternalKeydown, getOpenMetrics, flushEmptySearch });
</script>

<template>
	<N8nDropdownMenu
		ref="dropdownRef"
		:model-value="modelValue"
		:items="menuItems"
		:external-focus-target="inputElement"
		:reference="menuAnchor"
		:width="menuWidth"
		:extra-popper-class="$style.menuContent"
		:disabled="disabled"
		:loading="isSourcesLoading"
		:empty-text="emptyText"
		:search-placeholder="searchPlaceholder"
		placement="top-start"
		searchable
		search-mode="external"
		data-test-id="instance-ai-mention-menu"
		content-test-id="instance-ai-mention-menu-content"
		@update:model-value="emit('update:modelValue', $event)"
		@select="handleSelect"
		@submenu:toggle="handleSubmenuToggle"
	>
		<template #loading>
			<div ref="loadingState" :class="$style.loadingState">
				<N8nSpinner size="small" />
			</div>
		</template>
		<template v-if="sources.providerErrors.value.size > 0" #empty>
			<div :class="$style.errorState">
				<N8nText size="small">{{ i18n.baseText('instanceAi.mentions.loadError') }}</N8nText>
				<N8nButton size="small" variant="outline" @click="retrySources">
					{{ i18n.baseText('generic.retry') }}
				</N8nButton>
			</div>
		</template>
		<template #trigger>
			<N8nTooltip as-child :content="buttonLabel" placement="top">
				<N8nIconButton
					ref="triggerButton"
					icon="at-sign"
					variant="ghost"
					size="medium"
					:disabled="disabled"
					focusable-when-disabled
					:title="buttonLabel"
					:aria-label="buttonLabel"
					data-test-id="instance-ai-mention-button"
				/>
			</N8nTooltip>
		</template>
		<template #item-leading="{ item, ui }">
			<N8nIcon v-if="item.id === GATEWAY_SECTION_ID" icon="wallet" size="large" :class="ui.class" />
			<NodeIcon
				v-else-if="item.data?.gatewayAction"
				:node-type="item.data.nodeType"
				:size="16"
				:class="ui.class"
			/>
			<N8nIcon
				v-else-if="item.data?.item?.kind === 'workflow'"
				icon="workflow"
				size="large"
				:class="ui.class"
			/>
			<N8nIcon
				v-else-if="item.data?.item?.kind === 'group'"
				icon="group"
				size="large"
				:class="ui.class"
			/>
			<N8nIcon
				v-else-if="item.data?.item?.kind === 'agent'"
				icon="robot"
				size="large"
				:class="ui.class"
			/>
			<NodeIcon
				v-else-if="item.data?.item?.kind === 'node'"
				:node-type="item.data.nodeType"
				:size="16"
				:class="ui.class"
			/>
		</template>
		<template #item-label="{ item, ui }">
			<N8nText
				:class="ui.class"
				:title="item.label"
				size="medium"
				:color="item.disabled ? 'text-xlight' : 'text-dark'"
			>
				<AssistantMentionBreadcrumbs
					v-if="menuQuery && item.data?.item"
					:segments="item.data.item.breadcrumbs"
				/>
				<AssistantMentionBreadcrumbs
					v-else-if="menuQuery && item.data?.gatewayAction"
					:segments="[gatewayCreditsLabel, item.data.gatewayAction.title]"
				/>
				<template v-else>{{ item.label }}</template>
			</N8nText>
		</template>
		<template #item-trailing="{ item, ui }">
			<N8nText
				v-if="item.data?.item?.hasChildren && nodeCountOf(item.data.item) !== undefined"
				:class="ui.class"
				size="small"
				color="text-light"
			>
				{{ nodeCountOf(item.data.item) }}
			</N8nText>
		</template>
	</N8nDropdownMenu>
</template>

<style module lang="scss">
.menuContent {
	width: var(--n8n--dropdown-menu-width);
}

.loadingState {
	display: flex;
	justify-content: center;
	padding: var(--spacing--xs);
}

.errorState {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--xs);
}
</style>
