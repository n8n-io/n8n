<script setup lang="ts">
import type { PromotionDirection } from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { usePromotionUnresolvedSummary } from '../composables/usePromotionUnresolvedSummary';
import {
	N8nButton,
	N8nCallout,
	N8nCount,
	N8nEmptyState,
	N8nIcon,
	N8nLink,
	N8nResizeWrapper,
	N8nTabs,
	N8nText,
	N8nTooltip,
	useResizablePanel,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { VIEWS } from '@n8n/frontend-constants/views';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, ref, shallowRef, toRef, useId, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import PromotionBlockers from '../components/preview/PromotionBlockers.vue';
import PromotionChangeCards from '../components/preview/PromotionChangeCards.vue';
import PromotionResourceTree from '../components/preview/PromotionResourceTree.vue';
import PromotionReviewBlocker from '../components/preview/PromotionReviewBlocker.vue';
import ApplyUnresolvedDialog from '../components/ApplyUnresolvedDialog.vue';
import PromoteSelectionDialog from '../components/PromoteSelectionDialog.vue';
import { usePromotionAppliedState } from '../composables/usePromotionAppliedState';
import { usePromotionOperation, type OperationRequest } from '../composables/usePromotionOperation';
import { usePromotionResourceDetails } from '../composables/usePromotionResourceDetails';
import { usePromotionPreview } from '../composables/usePromotionPreview';
import { usePromotionSelection } from '../composables/usePromotionSelection';
import { getPromotionEnvironmentDetails, getPromotionResourceDetails } from '../promotions.api';
import { PROMOTIONS_SETTINGS_SCOPES, PROMOTIONS_SETTINGS_VIEW } from '../promotions.constants';
import {
	indexBlockers,
	indexByWorkflow,
	isBlocking,
	isWarningDependency,
	listBlockers,
	listDependencyBlockers,
	listOnlyDependencies,
	crossProjectMoveBlockers,
	toOperationRequest,
	scopeCheck,
	scopeNonBlockingToSelection,
	scopeToSelection,
	touchesDestructiveChange,
} from '../promotionOperation';
import {
	availableKeys,
	includedChangeCount,
	resolveInclusion,
	selectableKeys,
	totalChangeCount,
	type DisabledKeys,
	type ResourceKey,
} from '../promotionPreview.selection';
import { defaultActiveWorkflow, hasWorkflowDiff } from '../promotionPreview.workflow';
import { buildPreviewTree, cardOrder } from '../promotionPreview.tree';

/** Without a project, the page applies the whole instance. Users cannot select changes then. */
const props = defineProps<{ projectId?: string; direction: PromotionDirection }>();

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const projectContext = capabilityRegistry.use(capabilities.projectContext);
const rbacStore = useRBACStore();
const rootStore = useRootStore();
const documentTitle = useDocumentTitle({
	releaseChannel: useSettingsStore().settings.releaseChannel,
});

const projectId = toRef(props, 'projectId');
const direction = toRef(props, 'direction');
const isInstance = computed(() => props.projectId === undefined);

const {
	state,
	preview,
	check,
	graph,
	source,
	environment,
	refreshing,
	refreshFailed,
	errorMessage,
	refresh,
} = usePromotionPreview(projectId, direction);
// The page shows and enforces only the blockers of the workflows it lists. A whole-instance
// Apply stops for any blocker, also on a workflow that it does not change.
const scopedCheck = computed(() => {
	if (!check.value || !graph.value) return null;
	return isInstance.value ? check.value : scopeCheck(check.value, graph.value);
});
// A project-wide conflict blocks all of them, so it also stops a selection without workflows.
const selectableResourceKeys = computed(() => (graph.value ? selectableKeys(graph.value) : []));
// A missing dependency with a condition depends on the selection, and the selection depends on
// the blocked workflows. So the list of the Issues tab reads this copy of the selected keys, which
// exists before the selection and follows it.
const selectedKeys = shallowRef<ReadonlySet<ResourceKey>>(new Set());
// The missing dependencies that the Issues tab lists as rows of their own. Promote: what the
// selected workflows use, and the branch does not hold after the Promote. Nothing there stops the
// Promote. Apply: the dependencies that the other lists of the check do not detail, and that hold
// for the selection. A whole-instance Apply has no selection.
const missingDependencies = computed(() => {
	if (props.direction === 'promote') {
		return scopeToSelection(preview.value?.missingDependencies ?? [], selectedKeys.value);
	}
	const listed = listOnlyDependencies(
		scopedCheck.value?.missingDependencies ?? [],
		selectedKeys.value,
	);
	return isInstance.value ? listed : scopeNonBlockingToSelection(listed, selectedKeys.value);
});
const blockerList = computed(() => [
	...(scopedCheck.value
		? [
				...listBlockers(scopedCheck.value, selectableResourceKeys.value),
				// A dependency that stops the Apply, and that only the Issues tab lists.
				...listDependencyBlockers(missingDependencies.value),
			]
		: []),
	...(props.direction === 'promote' && graph.value ? crossProjectMoveBlockers(graph.value) : []),
]);
const blockers = computed(() => indexBlockers(blockerList.value));
// Apply waits for the answer of the dialog that lists the unresolved dependencies.
const unresolvedAnswer = shallowRef<((confirmed: boolean) => void) | null>(null);
const confirmUnresolved = async () =>
	await new Promise<boolean>((resolve) => {
		unresolvedAnswer.value = (confirmed) => {
			unresolvedAnswer.value = null;
			resolve(confirmed);
		};
	});
const operation = usePromotionOperation(projectId, direction, {
	preview,
	check,
	refresh,
	confirmUnresolved,
});
const selection = usePromotionSelection(graph, {
	// Each change of the selection makes a new set of blocked workflows. The selection must react
	// only when the keys of the set change. If not, the two never settle.
	disabled: computed<DisabledKeys>((previous) => {
		const { blocked } = blockers.value;
		const unchanged =
			previous?.size === blocked.size && [...blocked].every((key) => previous.has(key));
		return unchanged ? previous : blocked;
	}),
	locked: operation.isBusy,
});
watch(
	selection.selected,
	(keys) => {
		selectedKeys.value = keys;
	},
	{ immediate: true, flush: 'sync' },
);
// What the operation leaves unresolved, which the user must accept. Promote: every missing
// dependency of the selection. Apply: the entries of the Issues tab that do not stop the Apply.
// The tab lists them for the selection, so the confirmation names only the workflows that are
// selected now.
const unresolved = computed(() =>
	props.direction === 'promote'
		? missingDependencies.value
		: missingDependencies.value.filter(({ blocking }) => !blocking),
);
const { workflowCount: unresolvedWorkflowCount } = usePromotionUnresolvedSummary(
	() => unresolved.value,
	'promote',
);
// The notice names the effect on the workflows, so it shows only when a workflow uses a dependency.
const showUnresolvedNotice = computed(
	() => props.direction === 'promote' && unresolvedWorkflowCount.value > 0,
);
const unresolvedNotice = computed(() =>
	i18n.baseText('promotions.preview.unresolved.notice.promote', {
		adjustToNumber: unresolvedWorkflowCount.value,
		interpolate: { count: String(unresolvedWorkflowCount.value) },
	}),
);
const unresolvedCanPromote = computed(() =>
	i18n.baseText('promotions.preview.unresolved.notice.canPromote', {
		adjustToNumber: unresolvedWorkflowCount.value,
	}),
);
const dependencyWarnings = computed(() =>
	scopeToSelection(preview.value?.warnings ?? [], selection.selected.value),
);
const missingDependenciesByWorkflow = computed(() => indexByWorkflow(missingDependencies.value));
const activeWorkflowKey = ref<ResourceKey>();
const details = usePromotionResourceDetails(
	async (keys) => {
		const request = { commitSha: preview.value?.commitSha ?? null, keys };
		return props.projectId === undefined
			? await getPromotionEnvironmentDetails(
					rootStore.publicApiContext,
					source.value?.environmentId ?? '',
					request,
				)
			: await getPromotionResourceDetails(
					rootStore.publicApiContext,
					props.projectId,
					props.direction,
					request,
				);
	},
	preview,
	graph,
	activeWorkflowKey,
);

const projectName = computed(() => {
	if (props.projectId === undefined) return undefined;
	return projectContext.currentProject()?.id === props.projectId
		? projectContext.currentProject()?.name
		: preview.value?.resources.find(
				(resource) => resource.type === 'project' && resource.id === props.projectId,
			)?.name;
});
const title = computed(() => {
	if (!environment.value) {
		return i18n.baseText(`promotions.preview.title.${props.direction}`);
	}
	return i18n.baseText(
		projectName.value
			? `promotions.preview.title.project.${props.direction}`
			: `settings.promotions.${props.direction}.dialog.title`,
		{
			interpolate: { project: projectName.value ?? '', environment: environment.value.name },
		},
	);
});
watch(title, (value) => documentTitle.set(value), { immediate: true });

const tree = computed(() =>
	preview.value
		? buildPreviewTree(
				preview.value,
				{
					workflows: i18n.baseText('promotions.preview.tree.section.workflows'),
					workflowDependencies: i18n.baseText(
						'promotions.preview.tree.section.workflowDependencies',
					),
					otherProjects: i18n.baseText('promotions.preview.tree.otherProjects'),
					ownPersonalProject: i18n.baseText('promotions.preview.tree.ownPersonalProject'),
					group: (group) => i18n.baseText(`promotions.preview.tree.group.${group}`),
				},
				// Promote lists every dependency that it cannot carry, not only those of the selection.
				props.direction === 'promote' ? (preview.value.missingDependencies ?? []) : [],
				preview.value.warnings ?? [],
				{ missingOnly: props.direction === 'promote' },
			)
		: [],
);
const order = computed(() => (graph.value ? cardOrder(tree.value, graph.value.resources) : []));

// The inspected card lives in the URL, so a direct link opens it. Replacing the entry keeps
// browser Back on the page that opened the preview.
const inspectedKey = computed(() =>
	typeof route.query.resource === 'string' ? route.query.resource : undefined,
);
const cards = ref<InstanceType<typeof PromotionChangeCards>>();

const hasDiff = (key: ResourceKey) => {
	const resource = graph.value?.resources.get(key);
	return !!resource && hasWorkflowDiff(resource);
};

// One workflow diff is active at a time. A new preview keeps it while the workflow still has
// changes. The first preview activates the inspected or the first changed workflow.
watch(
	order,
	(keys, previous = []) => {
		const key = activeWorkflowKey.value;
		if (key ? keys.includes(key) && hasDiff(key) : previous.length > 0) return;
		activeWorkflowKey.value = graph.value
			? defaultActiveWorkflow(keys, graph.value.resources, inspectedKey.value)
			: undefined;
	},
	{ immediate: true },
);
watch(inspectedKey, (key) => {
	if (key && hasDiff(key)) activeWorkflowKey.value = key;
});
async function inspect(key: string) {
	if (hasDiff(key)) activeWorkflowKey.value = key;
	// The URL does not change for the same item, so scroll to its card again directly.
	if (key === inspectedKey.value) {
		await cards.value?.scrollToCard(key);
		return;
	}
	await router.replace({ query: { ...route.query, resource: key } });
}

const canOpenSettings = computed(() =>
	rbacStore.hasScope([...PROMOTIONS_SETTINGS_SCOPES], {}, { mode: 'allOf' }),
);

// The whole-instance Apply starts on the settings page, so it goes back there.
const backRoute = computed(() =>
	props.projectId === undefined
		? { name: PROMOTIONS_SETTINGS_VIEW }
		: { name: VIEWS.PROJECTS_WORKFLOWS, params: { projectId: props.projectId } },
);
const backLabel = computed(() =>
	i18n.baseText('promotions.preview.back', {
		interpolate: {
			project: isInstance.value
				? i18n.baseText('settings.promotions.title')
				: (projectContext.currentProject()?.name ?? ''),
		},
	}),
);

// A whole-instance Apply has no selection, so it counts every change.
const totalChanges = computed(() => {
	if (!graph.value) return 0;
	if (!isInstance.value) return totalChangeCount(graph.value);
	return [...graph.value.resources.values()].filter(({ change }) => change !== 'unchanged').length;
});
const includedChanges = computed(() =>
	graph.value ? includedChangeCount(graph.value, selection.inclusion.value) : 0,
);

const request = computed((): OperationRequest => {
	if (isInstance.value) {
		return {
			workflowIds: [],
			folderIds: [],
			credentialIds: [],
			confirmDestructiveChanges: blockerList.value.some(({ kind }) => kind === 'destructive'),
			confirmMissingDependencies: unresolved.value.length > 0,
			deletedProjects: (check.value?.conflicts ?? []).flatMap((conflict) =>
				conflict.code === 'project-deletion' ? conflict.project.name : [],
			),
		};
	}
	return {
		...(graph.value
			? toOperationRequest(graph.value, selection.selected.value)
			: { workflowIds: [], folderIds: [], credentialIds: [] }),
		confirmDestructiveChanges: touchesDestructiveChange(blockers.value, selection.selected.value),
		confirmMissingDependencies: unresolved.value.length > 0,
	};
});
const isDestructive = computed(
	() => request.value.confirmDestructiveChanges || !!request.value.deletedProjects?.length,
);
const hasSelectedBlocked = computed(() =>
	[...selection.selected.value].some((key) => blockers.value.blocked.has(key)),
);
const submitBlockedReason = computed(() => {
	// A folder that moved to another project stops the whole apply, so it blocks every selection.
	const movedFolders = scopedCheck.value?.movedFolders ?? [];
	if (movedFolders.length > 0) {
		return i18n.baseText('promotions.preview.submit.folderMoved', {
			adjustToNumber: movedFolders.length,
			interpolate: { folders: movedFolders.map(({ name }) => `"${name}"`).join(', ') },
		});
	}
	if (isInstance.value) {
		return blockerList.value.some(isBlocking)
			? i18n.baseText('promotions.preview.submit.blockedInstance')
			: undefined;
	}
	if (!hasSelectedBlocked.value) {
		// Users cannot select a blocked change. When every change is blocked, the page still says why
		// Apply is disabled, so the reason is not only in the tooltip of the button.
		return props.direction === 'apply' &&
			state.value === 'ready' &&
			totalChanges.value > 0 &&
			blockers.value.blocked.size > 0 &&
			availableChanges.value === 0
			? i18n.baseText('promotions.preview.submit.blockedTooltip.apply')
			: undefined;
	}
	return i18n.baseText(
		props.direction === 'promote'
			? 'promotions.preview.submit.blockedPromote'
			: 'promotions.preview.submit.blocked',
	);
});
const actionableChanges = computed(() => {
	if (!graph.value || scopedCheck.value?.movedFolders.length) return 0;
	if (isInstance.value) return totalChanges.value;
	const actionable = new Set(
		[...selection.selected.value].filter((key) => !blockers.value.blocked.has(key)),
	);
	return includedChangeCount(graph.value, resolveInclusion(graph.value, actionable));
});
const availableChanges = computed(() => {
	if (!graph.value || scopedCheck.value?.movedFolders.length) return 0;
	if (isInstance.value) return totalChanges.value;
	const available = new Set(availableKeys(graph.value, blockers.value.blocked));
	return includedChangeCount(graph.value, resolveInclusion(graph.value, available));
});
// The tooltip repeats the reason in short form. The callout below keeps the full text visible.
const submitBlockedReasonId = useId();
// Omit aria-describedby when no callout shows so N8nTooltip's as-child trigger keeps its own link.
const submitDescribedByAttrs = computed(() =>
	submitBlockedReason.value && !operation.error.value
		? { 'aria-describedby': submitBlockedReasonId }
		: {},
);
const submitTooltip = computed(() => {
	if (state.value === 'blocked') {
		return i18n.baseText('promotions.reviewBlocker.description');
	}
	if (!submitBlockedReason.value) {
		// A ready preview with no actionable changes has no callout, so the tooltip is the only hint.
		if (state.value !== 'ready' || actionableChanges.value !== 0) return undefined;
		if (isInstance.value || totalChanges.value === 0) {
			return i18n.baseText(`promotions.preview.badge.empty.${props.direction}`);
		}
		if (availableChanges.value === 0) {
			return i18n.baseText(`promotions.preview.submit.blockedTooltip.${props.direction}`);
		}
		return i18n.baseText(`promotions.preview.submit.selectTooltip.${props.direction}`);
	}
	return props.direction === 'apply' && !scopedCheck.value?.movedFolders.length
		? i18n.baseText('promotions.preview.submit.blockedTooltip.apply')
		: submitBlockedReason.value;
});
// A refresh or a running operation stops the button for a moment. It does not change this.
const hasSubmittableChanges = computed(
	() =>
		state.value === 'ready' &&
		!submitBlockedReason.value &&
		actionableChanges.value > 0 &&
		(props.direction === 'promote' || !!check.value),
);
const canSubmit = computed(
	() => hasSubmittableChanges.value && !refreshing.value && !operation.isBusy.value,
);
// The label does not name what stays unresolved. The confirmation says it, and repeats this label.
const submitLabel = computed(() =>
	i18n.baseText(`promotions.preview.submit.${props.direction}`, {
		adjustToNumber: actionableChanges.value,
		interpolate: { count: String(actionableChanges.value) },
	}),
);

// Promote asks for the optional commit message first. Apply confirms inside the operation.
const promoteDialogOpen = ref(false);
// Lives here, not in the dialog, so the typed message survives a failed promote.
const promoteCommitMessage = ref('');
const appliedState = usePromotionAppliedState({
	direction,
	commitSha: computed(() => preview.value?.commitSha ?? null),
});

async function onBindingCreated() {
	appliedState.recordBinding();
	await refresh();
}

// The router reuses this view across projects and directions, so neither a draft, an open
// dialog nor a count of created bindings may carry over.
watch([projectId, direction], () => {
	promoteCommitMessage.value = '';
	promoteDialogOpen.value = false;
	unresolvedAnswer.value?.(false);
	appliedState.reset();
});

async function onSubmit() {
	if (props.direction === 'promote') {
		promoteDialogOpen.value = true;
		return;
	}
	await operation.submit(request.value);
}

async function onPromoteConfirm(commitMessage: string | undefined) {
	promoteDialogOpen.value = false;
	await operation.submit({ ...request.value, commitMessage });
}

type PreviewTab = 'changes' | 'blockers';
const activeTab = ref<PreviewTab>('changes');
// Warnings do not count in either direction. On Apply, the blockers already hold a dependency
// that stops its workflows, so it counts one time. A dependency that only warns is in the
// section "Warnings".
const blockerCount = computed(() =>
	props.direction === 'apply'
		? blockerList.value.filter(isBlocking).length +
			missingDependencies.value.filter((entry) => !entry.blocking && !isWarningDependency(entry))
				.length
		: missingDependencies.value.length,
);
// Both directions always have the tab, so it does not appear and disappear when the selection
// changes. The count says how many issues there are, also when there is none.
const showBlockersTab = computed(() => {
	if (state.value !== 'ready') return false;
	return props.direction === 'apply' ? !!scopedCheck.value : true;
});
watch(showBlockersTab, (show) => {
	if (!show) activeTab.value = 'changes';
});
const tabs = computed(() => [
	{
		value: 'changes' as const,
		label: i18n.baseText('promotions.preview.tab.changes'),
	},
	...(showBlockersTab.value
		? [
				{
					value: 'blockers' as const,
					label: i18n.baseText('promotions.preview.tab.blockers'),
				},
			]
		: []),
]);

// The tree only opens the tab when the page has it. The control that opened the tab can be
// hidden now, so focus moves to the tab for keyboard users.
const tabRow = ref<HTMLElement | null>(null);
async function showBlockers() {
	if (!showBlockersTab.value) return;
	activeTab.value = 'blockers';
	await nextTick();
	tabRow.value?.querySelector<HTMLElement>('[data-test-id="tab-blockers"] [role="tab"]')?.focus();
}

async function inspectFromBlockers(key: string) {
	activeTab.value = 'changes';
	// The cards must be visible before the page scrolls to one.
	await nextTick();
	await inspect(key);
}

// Apply found blockers that the check did not show, so the page opens them.
watch(operation.notice, (notice) => {
	if (notice === 'newBlockers') activeTab.value = 'blockers';
});

// Users can resize the tree to read long names. The browser stores the width.
const panes = ref<HTMLElement | null>(null);
const treeResizer = useResizablePanel({
	container: panes,
	width: {
		localStorageKey: 'N8N_PROMOTION_PREVIEW_TREE_WIDTH',
		defaultSize: (size) => Math.min(Math.max(size * 0.24, 240), 340),
		minSize: 240,
		maxSize: (size) => Math.min(size * 0.5, 640),
		snap: true,
	},
});
</script>

<template>
	<div :class="$style.page" data-test-id="promotion-preview-page">
		<header :class="$style.header">
			<N8nLink :to="backRoute" theme="text" size="small" data-test-id="promotion-preview-back">
				<span :class="$style.back"><N8nIcon icon="arrow-left" size="small" />{{ backLabel }}</span>
			</N8nLink>
			<div :class="$style.titleRow" data-test-id="promotion-preview-title-row">
				<N8nText tag="h1" step="xl" :class="$style.title">{{ title }}</N8nText>
				<div :class="$style.actions">
					<N8nButton
						variant="outline"
						size="small"
						icon="refresh-cw"
						:loading="refreshing"
						:disabled="operation.isBusy.value"
						data-test-id="promotion-preview-refresh"
						@click="refresh"
					>
						{{ i18n.baseText('promotions.preview.refresh') }}
					</N8nButton>
					<N8nTooltip :disabled="!submitTooltip" placement="bottom" as-child>
						<!-- Plain text in the slot: reka-ui reads slot text for its aria-describedby target, and folder names are not HTML. -->
						<template #content>{{ submitTooltip }}</template>
						<N8nButton
							v-bind="submitDescribedByAttrs"
							:variant="isDestructive ? 'destructive' : 'brand'"
							size="small"
							:disabled="!canSubmit"
							:focusable-when-disabled="!!submitTooltip"
							:loading="operation.isRunning.value"
							data-test-id="promotion-preview-submit"
							@click="onSubmit"
						>
							{{ submitLabel }}
						</N8nButton>
					</N8nTooltip>
				</div>
			</div>
			<div ref="tabRow" :class="$style.tabRow">
				<N8nTabs
					v-model="activeTab"
					:options="tabs"
					:class="$style.tabs"
					data-test-id="promotion-preview-tabs"
				>
					<template #trailing="{ option }">
						<N8nCount v-if="option.value === 'changes' && graph" :count="totalChanges" />
						<N8nCount v-else-if="option.value === 'blockers'" :count="blockerCount" />
					</template>
				</N8nTabs>
			</div>
		</header>

		<div v-if="state === 'loading'" :class="$style.state" data-test-id="promotion-preview-loading">
			<N8nLoading :rows="6" />
		</div>
		<N8nEmptyState
			v-else-if="state === 'disconnected'"
			:class="$style.state"
			:icon="{ type: 'icon', value: 'git-branch' }"
			:heading="i18n.baseText(`promotions.preview.state.disconnected.${direction}.title`)"
			:description="
				i18n.baseText(
					canOpenSettings
						? 'promotions.preview.state.disconnected.admin'
						: 'promotions.preview.state.disconnected.member',
				)
			"
			:button-text="
				canOpenSettings ? i18n.baseText('promotions.preview.state.disconnected.action') : undefined
			"
			data-test-id="promotion-preview-disconnected"
			@click:button="router.push({ name: PROMOTIONS_SETTINGS_VIEW })"
		/>
		<N8nEmptyState
			v-else-if="state === 'error'"
			:class="$style.state"
			:icon="{ type: 'icon', value: 'circle-alert' }"
			:heading="i18n.baseText('promotions.preview.state.error')"
			:description="errorMessage ?? undefined"
			:button-text="i18n.baseText('promotions.preview.state.retry')"
			data-test-id="promotion-preview-error"
			@click:button="refresh"
		>
			<!-- The prop renders HTML, which would hide parts of an invalid id. -->
			<template #description>{{ errorMessage }}</template>
		</N8nEmptyState>
		<PromotionReviewBlocker
			v-else-if="state === 'blocked'"
			:class="$style.state"
			:can-read-review="preview?.blocker?.viewerCanRead === true"
		/>
		<N8nEmptyState
			v-else-if="state === 'empty'"
			:class="$style.state"
			:icon="{ type: 'icon', value: 'check' }"
			:heading="appliedState.emptyState.value.heading"
			:description="appliedState.emptyState.value.description"
			:data-test-id="appliedState.emptyState.value.testId"
		/>
		<template v-else-if="graph">
			<div v-if="operation.error.value || operation.notice.value" :class="$style.operationNotices">
				<N8nCallout
					v-if="operation.error.value"
					theme="danger"
					data-test-id="promotion-preview-operation-error"
				>
					<N8nText bold>{{ i18n.baseText(`promotions.preview.error.${direction}`) }}</N8nText>
					{{ operation.error.value.message }}
					{{ i18n.baseText(`promotions.preview.error.${operation.error.value.kind}`) }}
				</N8nCallout>
				<N8nCallout
					v-if="operation.notice.value"
					theme="warning"
					slim
					data-test-id="promotion-preview-operation-notice"
				>
					{{ i18n.baseText(`promotions.preview.notice.${operation.notice.value}`) }}
				</N8nCallout>
			</div>
			<div v-show="activeTab === 'changes'" ref="panes" :class="$style.panes">
				<N8nResizeWrapper
					:class="$style.tree"
					:style="{ width: `${treeResizer.width.value}px` }"
					:resizer="treeResizer"
					:supported-directions="['right']"
				>
					<PromotionResourceTree
						:tree="tree"
						:graph="graph"
						:selected="selection.selected.value"
						:inclusion="selection.inclusion.value"
						:inspected-key="inspectedKey"
						:disabled="blockers.blocked"
						:locked="operation.isBusy.value"
						:direction="direction"
						:blockers="blockers"
						:missing-dependencies="missingDependenciesByWorkflow"
						:selectable="!isInstance"
						@show-blockers="showBlockers"
						@toggle="selection.toggle"
						@toggle-container="selection.toggleAllInside"
						@toggle-group="selection.toggleGroup"
						@select-all="selection.selectAll"
						@clear="selection.clear"
						@inspect="inspect"
					/>
				</N8nResizeWrapper>
				<section :class="$style.cards">
					<!-- A disabled button cannot explain itself to keyboard users, so the reason shows here. -->
					<N8nCallout
						v-if="submitBlockedReason && !operation.error.value"
						:id="submitBlockedReasonId"
						theme="warning"
						slim
						data-test-id="promotion-preview-submit-blocked"
					>
						{{ submitBlockedReason }}
						<!-- The Issues tab of Promote does not list what disables Promote. -->
						<template v-if="showBlockersTab && direction === 'apply'" #trailingContent>
							<N8nButton variant="outline" size="small" @click="showBlockers">
								{{ i18n.baseText('promotions.preview.card.viewBlockers') }}
							</N8nButton>
						</template>
					</N8nCallout>
					<N8nCallout
						v-if="showUnresolvedNotice"
						theme="warning"
						slim
						role="status"
						data-test-id="promotion-preview-unresolved"
					>
						{{ unresolvedNotice }}
						<template v-if="hasSubmittableChanges">{{ unresolvedCanPromote }}</template>
						<template v-if="showBlockersTab" #trailingContent>
							<N8nButton variant="outline" size="small" @click="showBlockers">
								{{ i18n.baseText('promotions.preview.card.viewBlockers') }}
							</N8nButton>
						</template>
					</N8nCallout>
					<N8nCallout
						v-if="refreshFailed"
						theme="warning"
						slim
						data-test-id="promotion-preview-refresh-failed"
					>
						{{ i18n.baseText('promotions.preview.refreshFailed') }}
						{{ errorMessage }}
					</N8nCallout>
					<N8nCallout v-if="selection.dropped.value.length > 0" theme="info" slim>
						{{
							i18n.baseText('promotions.preview.dropped', {
								adjustToNumber: selection.dropped.value.length,
								interpolate: { count: String(selection.dropped.value.length) },
							})
						}}
					</N8nCallout>
					<PromotionChangeCards
						ref="cards"
						v-model:active-workflow="activeWorkflowKey"
						:order="order"
						:graph="graph"
						:direction="direction"
						:selected="selection.selected.value"
						:inclusion="selection.inclusion.value"
						:disabled="blockers.blocked"
						:locked="operation.isBusy.value"
						:entries="details.entries.value"
						:inspected-key="inspectedKey"
						:blockers="blockers"
						:selectable="!isInstance"
						@retry="details.retry"
						@refresh="refresh"
						@inspect="inspect"
						@toggle="selection.toggle"
						@toggle-container="selection.toggleAllInside"
						@show-blockers="showBlockers"
					/>
				</section>
			</div>
			<PromotionBlockers
				v-if="showBlockersTab"
				v-show="activeTab === 'blockers'"
				:key="direction"
				:class="$style.blockers"
				:check="scopedCheck"
				:missing-dependencies="missingDependencies"
				:dependency-warnings="dependencyWarnings"
				:busy="operation.isBusy.value"
				@refresh="onBindingCreated"
				@inspect="inspectFromBlockers"
			>
				<N8nCallout v-if="submitBlockedReason && !operation.error.value" theme="warning" slim>
					{{ submitBlockedReason }}
				</N8nCallout>
			</PromotionBlockers>
		</template>

		<PromoteSelectionDialog
			v-if="promoteDialogOpen && environment"
			v-model:open="promoteDialogOpen"
			v-model:commit-message="promoteCommitMessage"
			:change-count="includedChanges"
			:environment-name="environment.name"
			:create-branch-on-promotion="environment.createBranchOnPromotion ?? false"
			:provider-type="environment.providerType"
			:unresolved="unresolved"
			@confirm="onPromoteConfirm"
		/>
		<ApplyUnresolvedDialog
			v-if="unresolvedAnswer"
			:dependencies="unresolved"
			:change-count="actionableChanges"
			@confirm="unresolvedAnswer?.(true)"
			@cancel="unresolvedAnswer?.(false)"
		/>
	</div>
</template>

<style module lang="scss">
.page {
	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	min-height: 0;
}

.header {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	/* The same inset as the tree rows and the card panel, so the tab divider lines up with both. */
	padding: var(--spacing--sm) var(--spacing--sm) 0;
	background-color: var(--background--surface);
}

.titleRow {
	display: flex;
	align-items: flex-start;
	// The buttons wrap below the title when the page is too narrow for both.
	flex-wrap: wrap;
	gap: var(--spacing--2xs) var(--spacing--sm);
	width: 100%;
	margin-bottom: var(--spacing--2xs);
}

.title {
	// A long project or environment name wraps inside the title. It does not push the buttons away.
	// The buttons drop below the title only when the title would get narrower than this.
	flex: 1 1 20rem;
	min-width: 0;
	overflow-wrap: anywhere;
}

.back {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.tabRow {
	/* The line under the tabs runs over the padding of the header, from the left edge to the right edge. */
	width: calc(100% + 2 * var(--spacing--sm));
	margin-inline: calc(-1 * var(--spacing--sm));
	padding-inline: var(--spacing--sm);
	border-bottom: var(--border);
}

.tabs {
	flex: 1;
	min-width: 0;

	/* The design has a 38px tab list. The tab content has 4px above and 8px above the underline. The tab border takes 1px of each. The tab list is the first child. */
	& > :first-child {
		--n8n-tabs--height: calc(var(--height--lg) + var(--spacing--5xs));
		/* The grey line of the tab row is the border, so the tab list has none. It left a gap of 1px. */
		border-bottom-width: 0;
		/* The design has 8px between the tab title and the count. */
		--n8n-tabs--tab--gap: var(--spacing--2xs);
		--n8n-tabs--tab--padding: calc(var(--spacing--4xs) - var(--border-width)) var(--spacing--sm)
			calc(var(--spacing--2xs) + var(--spacing--5xs) - var(--border-width));
	}
}

// The title grows to fill the row, so the buttons sit on the right beside it. On their own line
// below the title they align to the left.
.actions {
	flex-shrink: 0;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.state {
	/* The empty states draw their own border, so the space goes outside them. */
	margin: var(--spacing--sm);
}

.operationNotices {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm) var(--spacing--sm) 0;
}

.blockers {
	flex: 1;
	min-height: 0;
}

.panes {
	display: flex;
	flex: 1;
	min-height: 0;
}

.tree {
	flex-shrink: 0;
	min-height: 0;
	border-right: var(--border);
	background-color: var(--background--surface);
}

.cards {
	display: flex;
	flex: 1;
	flex-direction: column;
	gap: var(--spacing--xs);
	min-width: 0;
	min-height: 0;
	overflow-y: auto;
	padding: var(--spacing--sm);
}
</style>
