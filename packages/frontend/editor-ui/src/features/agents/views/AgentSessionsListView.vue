<script lang="ts" setup>
import {
	AGENT_SESSION_ASSISTANT_KEY,
	OPEN_AGENT_PREVIEW_KEY,
} from '../components/agentBuilderInjectionKeys';
import { useAgentConfirmationModal } from '../composables/useAgentConfirmationModal';
import { useDocumentVisibility } from '@/app/composables/useDocumentVisibility';
import { useToast } from '@n8n/composables/useToast';
import { useClipboard } from '@n8n/composables/useClipboard';
import { AGENT_PREVIEW_HANDOFF_MAX_SESSIONS } from '@n8n/api-types';
import { MODAL_CONFIRM } from '@/app/constants';
import { useAgentSessionsStore } from '@/features/agents/agentSessions.store';
import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import { useAgentsModelComparisonFlag } from '@/features/agents/composables/useAgentsModelComparisonFlag';
import { AGENT_SESSION_DETAIL_VIEW } from '@/features/agents/constants';
import { useThreadTitle } from '@/features/agents/utils/thread-title';
import { buildAgentSessionFixWithAssistantPrompt } from '@/features/agents/utils/fix-with-assistant';
import type { SessionTreeRow } from '@/features/agents/utils/session-tree';
import { useAgentSessionStop } from '@/features/agents/composables/useAgentSessionStop';
import { useAgentAttentionFlags } from '@/features/agents/composables/useAgentAttentionFlags';
import {
	useAgentTelemetry,
	type AgentSessionFilterName,
} from '@/features/agents/composables/useAgentTelemetry';
import type {
	AgentExecutionThread,
	AgentSessionFilters,
} from '@/features/agents/composables/useAgentThreadsApi';
import AgentSessionsFilter from '@/features/agents/components/AgentSessionsFilter.vue';
import AgentSessionFlagCard from '../components/AgentSessionFlagCard.vue';
import AgentSessionListItem from '../components/AgentSessionListItem.vue';
import AgentSessionListItemSkeleton from '../components/AgentSessionListItemSkeleton.vue';
import AgentTestButton from '@/features/agents/components/AgentTestButton.vue';
import { generateWhimsicalLabel } from '@/features/ai/shared/utils/whimsicalLabel';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { N8nButton, N8nEmptyState, N8nSegmentControl, N8nSwitch } from '@n8n/design-system';
import type { DropdownMenuItemProps } from '@n8n/design-system';

const sessionFilterFields: Array<[keyof AgentSessionFilters, AgentSessionFilterName]> = [
	['status', 'status'],
	['origin', 'origin'],
	['startDate', 'start_date'],
	['endDate', 'end_date'],
];

const props = withDefaults(
	defineProps<{
		embedded?: boolean;
		projectId?: string;
		agentId?: string;
		manageStoreLifecycle?: boolean;
	}>(),
	{
		embedded: false,
		projectId: undefined,
		agentId: undefined,
		manageStoreLifecycle: true,
	},
);

const openAgentPreview = inject(OPEN_AGENT_PREVIEW_KEY, undefined);
const i18n = useI18n();
const threadTitleOf = useThreadTitle();
const route = useRoute();
const router = useRouter();
const toast = useToast();
const clipboard = useClipboard();
const { openAgentConfirmationModal } = useAgentConfirmationModal();
const sessionsStore = useAgentSessionsStore();
const agentTelemetry = useAgentTelemetry();
const sessionAssistant = inject(AGENT_SESSION_ASSISTANT_KEY, undefined);
const fixingThreadId = ref<string | null>(null);
const { onDocumentVisible } = useDocumentVisibility();
let disposed = false;
let managesStoreLifecycle = false;

const projectId = computed(() => props.projectId ?? (route.params.projectId as string));
const agentId = computed(() => props.agentId ?? (route.params.agentId as string));
const { canStop, stoppingSessionIds, stop: stopSession } = useAgentSessionStop(projectId, agentId);
const {
	flags: attentionFlags,
	flaggedSessionIds,
	count: flaggedSessionCount,
	dismiss: dismissFlags,
} = useAgentAttentionFlags(projectId, agentId);

// The row menu adds a session to the examples, or removes it.
const goldCasesStore = useAgentGoldCasesStore();
const isComparisonFlagEnabled = useAgentsModelComparisonFlag();
const { canUpdate } = useAgentPermissions(projectId);
// Marking an example writes eval data, so it needs the update scope as well as the flag.
const exampleEnabled = computed(() => isComparisonFlagEnabled.value && canUpdate.value);
watch(
	[projectId, agentId, exampleEnabled],
	async ([targetProjectId, targetAgentId, enabled]) => {
		if (!enabled || !targetProjectId || !targetAgentId) return;
		try {
			await goldCasesStore.load(targetProjectId, targetAgentId);
		} catch (error) {
			toast.showError(error, i18n.baseText('agentSessions.goldCase.loadError.title'));
		}
	},
	{ immediate: true },
);

async function toggleExample(thread: AgentExecutionThread) {
	const next = goldCasesStore.stateFor(thread.id) === 'gold' ? 'rejected' : 'gold';
	try {
		await goldCasesStore.setState(projectId.value, agentId.value, thread.id, next);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentSessions.goldCase.error.title'));
	}
}

// Comparisons replay chats as "Replay: <model> #n". They are not chats of users, so the list hides
// them until the builder asks for them in the filter. Only comparisons make replays, so the list
// hides nothing (and the filter has no switch) when comparisons are off.
// TODO: match on a replay field of the sessions API once it has one, not on the title.
const showReplays = ref(false);
const isReplay = (thread: AgentExecutionThread) =>
	isComparisonFlagEnabled.value && Boolean(thread.title?.startsWith('Replay: '));
const isExample = (thread: AgentExecutionThread) =>
	exampleEnabled.value && goldCasesStore.stateFor(thread.id) === 'gold';

type SessionsView = 'all' | 'examples';
const view = ref<SessionsView>('all');
const shownThreads = computed(() =>
	sessionsStore.threads.filter((thread) => showReplays.value || !isReplay(thread)),
);
const visibleThreads = computed(() =>
	view.value === 'examples' ? shownThreads.value.filter(isExample) : shownThreads.value,
);
const replayIds = computed(
	() => new Set(sessionsStore.threads.filter(isReplay).map(({ id }) => id)),
);
const exampleCount = computed(
	() =>
		goldCasesStore.goldCases.filter(
			({ threadId }) => showReplays.value || !replayIds.value.has(threadId),
		).length,
);
const viewOptions = computed(() => [
	{ label: i18n.baseText('agentSessions.chips.all'), value: 'all' as const },
	{ label: i18n.baseText('agentSessions.chips.examples'), value: 'examples' as const },
]);
const viewCount = (value: SessionsView) =>
	value === 'examples' ? exampleCount.value : shownThreads.value.length;

// Hidden replays and the Examples view can leave few rows on the loaded pages. Load more pages
// until the list has some rows, or every example is loaded, up to a limit.
const MIN_VISIBLE_ROWS = 10;
const MAX_FILL_PAGES = 20;
let fillPages = 0;
watch(
	() =>
		[
			visibleThreads.value.length,
			view.value,
			sessionsStore.nextCursor,
			sessionsStore.loading,
		] as const,
	async ([visible, currentView, cursor, loading]) => {
		const target = currentView === 'examples' ? exampleCount.value : MIN_VISIBLE_ROWS;
		if (loading || !cursor || visible >= target || fillPages >= MAX_FILL_PAGES) return;
		fillPages++;
		try {
			await sessionsStore.loadMore(projectId.value, agentId.value);
		} catch {
			// The "Load more" button stays for a manual retry.
		}
	},
	{ immediate: true },
);

const hasActiveFilters = computed(() => {
	const { status, origin, startDate, endDate, sessionIds } = sessionsStore.filters;
	return (
		status !== 'all' ||
		origin !== 'all' ||
		Boolean(startDate) ||
		Boolean(endDate) ||
		sessionIds !== undefined
	);
});

/** AgentBuilderView provides the Assistant. It is available when Instance AI is ready. */
const hasAssistantEnabled = computed(() => sessionAssistant?.isAvailable.value ?? false);
const sentFlagIds = ref(new Set<string>());
const unsentFlags = computed(() =>
	attentionFlags.value.filter(({ id }) => !sentFlagIds.value.has(id)),
);
const hasSentToAssistant = computed(() => unsentFlags.value.length === 0);

watch([projectId, agentId], () => {
	sentFlagIds.value = new Set();
});

const FLAG_CARD_ACTION = {
	viewSessions: 'viewSessions',
	dismiss: 'dismiss',
} as const;

const flagCardActions = computed<Array<DropdownMenuItemProps<string>>>(() => [
	{
		id: FLAG_CARD_ACTION.viewSessions,
		label: i18n.baseText('agentSessions.flagCard.viewSessions'),
		icon: { type: 'icon', value: 'eye' },
		iconSize: 'medium',
	},
	{
		id: FLAG_CARD_ACTION.dismiss,
		label: i18n.baseText('agentSessions.flagCard.dismiss'),
		icon: { type: 'icon', value: 'circle-x' },
		iconSize: 'medium',
	},
]);

async function onFlagCardAction(actionId: string) {
	if (actionId === FLAG_CARD_ACTION.viewSessions) {
		await onFiltersChange({
			...sessionsStore.filters,
			sessionIds: [...flaggedSessionIds.value],
		});
		return;
	}

	if (actionId !== FLAG_CARD_ACTION.dismiss) return;
	try {
		await dismissFlags([...attentionFlags.value]);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentSessions.flagCard.showError.dismiss'));
	}
}

/**
 * Hand unsent flagged sessions to the Assistant. The first session fills the
 * context chip. The Assistant reads each session in `threadIds` with `agent-context`,
 * finds the shared root cause, and fixes the agent.
 * One hand-off carries at most AGENT_PREVIEW_HANDOFF_MAX_SESSIONS sessions.
 * Keep the flags until the user dismisses them.
 */
async function sendFlaggedSessionsToAssistant() {
	if (!sessionAssistant || !hasAssistantEnabled.value || hasSentToAssistant.value) return;

	const sentFlags = unsentFlags.value.slice(0, AGENT_PREVIEW_HANDOFF_MAX_SESSIONS);
	const sentIds = sentFlagIds.value;
	const threadIds = [...new Set(sentFlags.map(({ sessionId }) => sessionId))];
	const [firstThreadId] = threadIds;
	if (!firstThreadId) return;

	const firstThread = sessionsStore.threads.find(({ id }) => id === firstThreadId);
	try {
		const handed = await sessionAssistant.handoff({
			projectId: projectId.value,
			agentId: agentId.value,
			threadId: firstThreadId,
			threadIds,
			agentName: firstThread?.agentName,
			initialDraft: {
				text: i18n.baseText('agentSessions.flagCard.fixPrompt', {
					adjustToNumber: threadIds.length,
					interpolate: { count: String(threadIds.length) },
				}),
				prefillType: 'handoff_agent_change_request',
			},
		});
		if (!handed) return;
		for (const { id } of sentFlags) {
			sentIds.add(id);
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('instanceAi.handoff.openFailed.title'));
	}
}

/** Keep each label until its session leaves reasoning. Polls must not replace it. */
const reasoningLabels = ref(new Map<string, BaseTextKey>());

watch(
	() =>
		sessionsStore.threads.flatMap((thread) =>
			thread.status === 'running' && thread.latestActivity?.type === 'reasoning' ? [thread.id] : [],
		),
	(threadIds) => {
		const labels = new Map<string, BaseTextKey>();
		for (const threadId of threadIds) {
			labels.set(threadId, reasoningLabels.value.get(threadId) ?? generateWhimsicalLabel());
		}
		reasoningLabels.value = labels;
	},
	{ immediate: true },
);

function byCreatedAt(a: AgentExecutionThread, b: AgentExecutionThread) {
	return a.createdAt.localeCompare(b.createdAt);
}

/**
 * Groups sub-agent sessions under their parent session and flattens the result in display order.
 * A session whose parent is not in the list (other agent, other page, filtered out) stays a root.
 * Roots keep the store order. Children sort by start time.
 */
function buildSessionTree(threads: AgentExecutionThread[]): SessionTreeRow[] {
	const ids = new Set(threads.map((thread) => thread.id));
	const childrenByParent = new Map<string, AgentExecutionThread[]>();
	const roots: AgentExecutionThread[] = [];

	for (const thread of threads) {
		const parentId = thread.parentThreadId;
		if (parentId && parentId !== thread.id && ids.has(parentId)) {
			const siblings = childrenByParent.get(parentId) ?? [];
			siblings.push(thread);
			childrenByParent.set(parentId, siblings);
		} else {
			roots.push(thread);
		}
	}

	const rows: SessionTreeRow[] = [];
	const visited = new Set<string>();

	function visit(thread: AgentExecutionThread, depth: number, isLast: boolean, guides: boolean[]) {
		/** Protects against a parent cycle in bad data. */
		if (visited.has(thread.id)) return;
		visited.add(thread.id);

		const children = (childrenByParent.get(thread.id) ?? []).sort(byCreatedAt);
		rows.push({ thread, depth, isLast, hasChildren: children.length > 0, guides });

		/** Roots do not draw a rail, so only levels deeper than 1 add a guide. */
		const childGuides = depth === 0 ? [] : [...guides, !isLast];
		children.forEach((child, index) => {
			visit(child, depth + 1, index === children.length - 1, childGuides);
		});
	}

	roots.forEach((root) => visit(root, 0, true, []));
	/** Sessions in a parent cycle are never reached from a root, so show them as roots. */
	for (const thread of threads) {
		if (!visited.has(thread.id)) visit(thread, 0, true, []);
	}
	return rows;
}

const sessionRows = computed(() => buildSessionTree(visibleThreads.value));

function onVisibilityChange() {
	/** Refresh after a hidden tab becomes visible. Keep the loaded pages. */
	if (disposed || !managesStoreLifecycle || !sessionsStore.autoRefresh) return;
	if (!projectId.value || !agentId.value) return;
	void sessionsStore.refreshThreads(projectId.value, agentId.value);
}

onDocumentVisible(onVisibilityChange);

onMounted(async () => {
	if (!props.manageStoreLifecycle) return;
	managesStoreLifecycle = true;

	if (projectId.value && agentId.value) {
		try {
			await sessionsStore.fetchThreads(projectId.value, agentId.value);
			if (disposed) return;
			sessionsStore.startAutoRefresh();
		} catch (error) {
			if (disposed) return;
			toast.showError(error, i18n.baseText('agentSessions.showError.load'));
		}
	}
});

onBeforeUnmount(() => {
	disposed = true;
	if (!managesStoreLifecycle) return;

	sessionsStore.stopAutoRefresh();
});

async function fixWithAssistant(thread: AgentExecutionThread) {
	if (!sessionAssistant?.isAvailable.value || fixingThreadId.value || thread.status !== 'error')
		return;

	fixingThreadId.value = thread.id;
	try {
		const failure = thread.failureSummary?.latest;
		await sessionAssistant.handoff({
			projectId: thread.projectId,
			agentId: thread.agentId,
			threadId: thread.id,
			agentName: thread.agentName,
			sessionTitle: threadTitleOf(thread),
			executionId: failure?.executionId,
			initialDraft: {
				text: buildAgentSessionFixWithAssistantPrompt(
					failure?.message || i18n.baseText('agentSessions.status.error'),
					i18n,
				),
				prefillType: 'handoff_agent_change_request',
			},
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('instanceAi.handoff.openFailed.title'));
	} finally {
		fixingThreadId.value = null;
	}
}

/** Only Test and Assistant sessions of this agent can continue when preview can open. */
function canOpenInPreview(thread: AgentExecutionThread): boolean {
	return (
		Boolean(openAgentPreview?.canOpen.value) &&
		thread.canContinueInPreview &&
		thread.agentId === agentId.value
	);
}

function canFixWithAssistant(thread: AgentExecutionThread): boolean {
	return hasAssistantEnabled.value && thread.status === 'error';
}

async function copySessionId(thread: AgentExecutionThread) {
	try {
		await clipboard.copy(thread.id);
		toast.showMessage({ title: i18n.baseText('generic.copiedToClipboard'), type: 'success' });
	} catch (error) {
		toast.showError(error, i18n.baseText('generic.error'));
	}
}

function rowActions(thread: AgentExecutionThread): Array<DropdownMenuItemProps<string>> {
	const actions: Array<DropdownMenuItemProps<string>> = [];
	if (thread.status === 'running' && canStop.value) {
		actions.push({
			id: 'stop',
			label: i18n.baseText('agentSessions.stop'),
			icon: { type: 'icon', value: 'square' },
			iconSize: 'medium',
			destructive: true,
			disabled: stoppingSessionIds.value.has(thread.id),
		});
	}

	if (thread.parentThreadId && thread.parentAgentId) {
		actions.push({
			id: 'goToParentRun',
			label: i18n.baseText('agentSessions.goToParentRun'),
			icon: { type: 'icon', value: 'arrow-up-right' },
			iconSize: 'medium',
		});
	}

	if (canOpenInPreview(thread)) {
		actions.push({
			id: 'openSession',
			label: i18n.baseText('agentSessions.openSession'),
			icon: { type: 'icon', value: 'message-circle' },
			iconSize: 'medium',
			divided: actions.length > 0,
		});
	}

	actions.push({
		id: 'copyId',
		label: i18n.baseText('agentSessions.copyId'),
		icon: { type: 'icon', value: 'copy' },
		iconSize: 'medium',
	});

	if (canFixWithAssistant(thread)) {
		actions.push({
			id: 'fixWithAssistant',
			label: i18n.baseText('agentSessions.fixWithAssistant'),
			icon: { type: 'icon', value: 'sparkles' },
			iconSize: 'medium',
			disabled: fixingThreadId.value !== null,
			divided: true,
		});
	}

	// A failed session cannot be an example.
	if (exampleEnabled.value && thread.status !== 'error') {
		actions.push({
			id: 'example',
			label: i18n.baseText(
				goldCasesStore.stateFor(thread.id) === 'gold'
					? 'agentSessions.example.action.remove'
					: 'agentSessions.example.action.mark',
			),
			icon: { type: 'icon', value: 'thumbs-up' },
			iconSize: 'medium',
			divided: true,
		});
	}

	actions.push({
		id: 'delete',
		label: i18n.baseText('generic.delete'),
		icon: { type: 'icon', value: 'trash-2' },
		iconSize: 'medium',
		divided: true,
	});

	return actions;
}

async function onAction(actionId: string, thread: AgentExecutionThread) {
	if (actionId === 'stop') {
		if (thread.status !== 'running') return;
		const targetProjectId = projectId.value;
		const targetAgentId = agentId.value;
		if (await stopSession(thread.id, thread.agentId)) {
			await sessionsStore.refreshThreads(targetProjectId, targetAgentId);
		}
		return;
	}

	if (actionId === 'goToParentRun') {
		if (!thread.parentAgentId || !thread.parentThreadId) return;
		void router.push({
			name: AGENT_SESSION_DETAIL_VIEW,
			params: {
				projectId: projectId.value,
				agentId: thread.parentAgentId,
				threadId: thread.parentThreadId,
			},
		});
		return;
	}

	if (actionId === 'openSession') {
		if (canOpenInPreview(thread)) await openAgentPreview?.open(thread.id);
		return;
	}

	if (actionId === 'copyId') {
		await copySessionId(thread);
		return;
	}

	if (actionId === 'fixWithAssistant') {
		await fixWithAssistant(thread);
		return;
	}

	if (actionId === 'example') {
		await toggleExample(thread);
		return;
	}

	if (actionId !== 'delete') return;

	const targetProjectId = projectId.value;
	const targetAgentId = agentId.value;
	const confirmed = await openAgentConfirmationModal({
		title: i18n.baseText('agentSessions.deleteConfirm.headline'),
		description: i18n.baseText('agentSessions.deleteConfirm.message'),
		isDestructive: true,
		confirmButtonText: i18n.baseText('agentSessions.deleteConfirm.confirmButtonText'),
		cancelButtonText: i18n.baseText('generic.cancel'),
	});

	if (confirmed !== MODAL_CONFIRM) return;

	try {
		await sessionsStore.deleteThread(targetProjectId, thread.agentId, thread.id);
		await sessionsStore.refreshThreads(targetProjectId, targetAgentId);
		toast.showMessage({
			title: i18n.baseText('agentSessions.showMessage.deleted'),
			type: 'success',
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('agentSessions.showError.delete'));
	}
}

async function loadMore() {
	try {
		await sessionsStore.loadMore(projectId.value, agentId.value);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentSessions.showError.load'));
	}
}

function onAutoRefreshChange(enabled: boolean) {
	if (enabled) sessionsStore.startAutoRefresh();
	else sessionsStore.stopAutoRefresh();
}

async function onFiltersChange(value: AgentSessionFilters) {
	const filterNames = sessionFilterFields
		.filter(
			([field]) => JSON.stringify(sessionsStore.filters[field]) !== JSON.stringify(value[field]),
		)
		.map(([, name]) => name);
	if (filterNames.length > 0) {
		agentTelemetry.trackAppliedSessionFilter({ agentId: agentId.value, filterNames });
	}
	try {
		await sessionsStore.setFilters(projectId.value, agentId.value, value);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentSessions.showError.load'));
	}
}
</script>

<template>
	<div :class="[$style.wrapper, { [$style.embedded]: props.embedded }]">
		<div :class="$style.filters">
			<div :class="$style.filtersStart">
				<N8nSegmentControl
					v-if="exampleEnabled"
					v-model="view"
					:options="viewOptions"
					data-test-id="agent-sessions-view"
				>
					<template #option="option">
						{{ option.label }}
						<span :class="$style.viewCount">{{ viewCount(option.value) }}</span>
					</template>
				</N8nSegmentControl>
				<N8nSwitch
					v-model="sessionsStore.autoRefresh"
					data-test-id="agent-sessions-auto-refresh-switch"
					:label="i18n.baseText('executionsList.autoRefresh')"
					@update:model-value="onAutoRefreshChange"
				/>
			</div>
			<AgentSessionsFilter
				v-model:show-replays="showReplays"
				:offer-replays="isComparisonFlagEnabled"
				:model-value="sessionsStore.filters"
				@filter-changed="onFiltersChange"
			/>
		</div>
		<AgentSessionFlagCard
			:count="flaggedSessionCount"
			:actions="flagCardActions"
			:has-assistant-enabled="hasAssistantEnabled"
			:has-sent-to-assistant="hasSentToAssistant"
			@fix-error="sendFlaggedSessionsToAssistant"
			@action="onFlagCardAction"
		/>
		<ul :class="$style.listContainer">
			<AgentSessionListItemSkeleton v-if="sessionsStore.loading && !sessionsStore.threads.length" />
			<li v-if="!visibleThreads.length && !sessionsStore.loading">
				<N8nEmptyState
					:class="$style.emptyState"
					:icon="{ type: 'icon', value: 'bot' }"
					:hide-border="true"
				>
					<template #heading>
						<span data-test-id="agent-sessions-empty">
							{{
								i18n.baseText(
									view === 'examples'
										? 'agentSessions.goldCase.filter.empty'
										: hasActiveFilters
											? 'agentSessions.emptyWithFilters'
											: 'agentSessions.empty',
								)
							}}
						</span>
					</template>
					<template
						v-if="!hasActiveFilters && view === 'all' && openAgentPreview"
						#additionalContent
					>
						<AgentTestButton
							variant="solid"
							:is-runnable="openAgentPreview.isRunnable.value"
							:validation-issues="openAgentPreview.validationIssues.value"
							@open-preview="openAgentPreview.open()"
						/>
					</template>
					<template v-if="!hasActiveFilters && view === 'all'" #description>
						<span data-test-id="agent-sessions-empty-description">
							{{ i18n.baseText('agentSessions.emptyDescription') }}
						</span>
					</template>
				</N8nEmptyState>
			</li>
			<AgentSessionListItem
				v-for="row in sessionRows"
				v-else
				:key="row.thread.id"
				:row="row"
				:project-id="projectId"
				:agent-id="row.thread.agentId"
				:actions="rowActions(row.thread)"
				:reasoning-label="reasoningLabels.get(row.thread.id)"
				:is-example="isExample(row.thread)"
				:can-toggle-example="exampleEnabled && row.thread.status !== 'error'"
				@action="onAction($event, row.thread)"
				@toggle-example="toggleExample(row.thread)"
			/>
			<li v-if="sessionsStore.nextCursor" :class="$style.loadMore">
				<N8nButton
					icon="refresh-cw"
					variant="ghost"
					:title="i18n.baseText('agentSessions.loadMore')"
					:label="i18n.baseText('agentSessions.loadMore')"
					:loading="sessionsStore.loading"
					data-test-id="agent-sessions-load-more"
					@click="loadMore"
				/>
			</li>
		</ul>
	</div>
</template>

<style module lang="scss">
.wrapper {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: var(--spacing--lg);
	height: 100%;
	min-width: 0;
	min-height: 0;
	overflow-y: auto;
	scrollbar-width: thin;
	scrollbar-color: var(--border-color) transparent;

	--n8n-agent-session-list-row--radius: var(--radius);
}

.embedded {
	height: auto;
	padding: 0;
	overflow-y: visible;
}

.listContainer {
	display: flex;
	flex-direction: column;
	gap: 0;
	margin: 0;
	list-style: none;
	background-color: var(--background--surface);
	/** Outer radius = row radius + container padding, so row corners stay concentric. */
	border-radius: calc(var(--n8n-agent-session-list-row--radius) + var(--spacing--5xs));
	padding: var(--spacing--5xs);
	outline: var(--border);
	box-shadow: var(--shadow--xs);
}

.filters {
	display: flex;
	align-items: center;
	justify-content: space-between;
}

.filtersStart {
	// The DS switch fills its on state with the brand token. Agents use the V4 near-black primary
	// for a selected state, as on the solid button and the radio in How Improve works.
	--switch--color--background--active: var(--color--primary);

	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
}

.viewCount {
	margin-inline-start: var(--spacing--4xs);
	color: var(--text-color--subtler);
	font-variant-numeric: tabular-nums;
}

.emptyState {
	display: flex;
	flex-direction: column;
	justify-content: center;
	align-items: center;
	gap: var(--spacing--xs);
	text-align: center;
	aspect-ratio: 4/2;
}

.loadMore {
	display: flex;
	justify-content: center;
	align-items: center;
	padding: var(--spacing--3xs);
	border-top: 1px solid var(--border-color);
	margin-inline: calc(var(--spacing--5xs) * -1);
	margin-top: var(--spacing--5xs);

	> button {
		width: 100%;
		border-radius: var(--n8n-agent-session-list-row--radius);
	}
}
</style>
