<script lang="ts" setup>
import { n8nChatOriginLabelKey } from '../composables/useAgentsN8nChatVariantC';
import { AGENT_SESSION_ASSISTANT_KEY } from '../components/agentBuilderInjectionKeys';
import { useAgentConfirmationModal } from '../composables/useAgentConfirmationModal';
import { useToast } from '@n8n/composables/useToast';
import { AGENT_PREVIEW_HANDOFF_MAX_SESSIONS } from '@n8n/api-types';
import { MODAL_CONFIRM } from '@/app/constants';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { useAgentSessionsStore } from '@/features/agents/agentSessions.store';
import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import AgentGoldCaseToggle from '@/features/agents/components/AgentGoldCaseToggle.vue';
import AgentGoldMedalIcon from '@/features/agents/components/AgentGoldMedalIcon.vue';
import { useAgentEvalsFlag } from '@/features/ai/evaluation.ee/composables/useAgentEvalsFlag';
import {
	AGENT_MODEL_COMPARISON_LIST_VIEW,
	AGENT_MODEL_COMPARISON_MODAL_KEY,
	AGENT_SESSION_DETAIL_VIEW,
} from '@/features/agents/constants';
import { useUIStore } from '@/app/stores/ui.store';
import { useThreadTitle } from '@/features/agents/utils/thread-title';
import { useAgentSessionStop } from '@/features/agents/composables/useAgentSessionStop';
import { useAgentAttentionFlags } from '@/features/agents/composables/useAgentAttentionFlags';
import {
	useAgentTelemetry,
	type AgentSessionFilterName,
} from '@/features/agents/composables/useAgentTelemetry';
import type {
	AgentExecutionThread,
	AgentSessionFilters,
	AgentSessionStatus,
} from '@/features/agents/composables/useAgentThreadsApi';
import AgentSessionsFilter from '@/features/agents/components/AgentSessionsFilter.vue';
import AgentSessionFlagCard from '../components/AgentSessionFlagCard.vue';
import { useI18n } from '@n8n/i18n';
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
	N8nActionDropdown,
	N8nButton,
	N8nCheckbox,
	N8nBadge,
	N8nTableBase,
	N8nText,
} from '@n8n/design-system';
import type { ActionDropdownItem, DropdownMenuItemProps, IconName } from '@n8n/design-system';
import { ElSkeletonItem } from 'element-plus';

type TraceTarget = { agentId: string; threadId: string };
type OriginPresentation = { icon: IconName; label: string };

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

const i18n = useI18n();
const threadTitleOf = useThreadTitle();
const route = useRoute();
const router = useRouter();
const toast = useToast();
const { openAgentConfirmationModal } = useAgentConfirmationModal();
const sessionsStore = useAgentSessionsStore();
const agentTelemetry = useAgentTelemetry();
const sessionAssistant = inject(AGENT_SESSION_ASSISTANT_KEY, undefined);
let disposed = false;
let managesStoreLifecycle = false;

const projectId = computed(() => props.projectId ?? (route.params.projectId as string));
const agentId = computed(() => props.agentId ?? (route.params.agentId as string));
const { canStop, stoppingSessionIds, stop: stopSession } = useAgentSessionStop(projectId, agentId);

const goldCasesStore = useAgentGoldCasesStore();
const isEvalsEnabled = useAgentEvalsFlag();
const { canUpdate, canExecute } = useAgentPermissions(projectId);
const uiStore = useUIStore();
// Starting a comparison needs the execute scope, and the same flag as the gold cases.
const comparisonEnabled = computed(() => isEvalsEnabled.value && canExecute.value);
// Marking a gold case writes eval data, so it needs the update scope as well as the flag.
const goldCaseEnabled = computed(() => isEvalsEnabled.value && canUpdate.value);
const columnCount = computed(() => (goldCaseEnabled.value ? 6 : 5));

watch(
	[projectId, agentId, goldCaseEnabled],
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

// Shows only the gold cases. A gold case can be on a page that is not loaded yet, so the filter
// loads pages until it has found every gold case, up to a limit.
const MAX_GOLD_FILTER_PAGES = 20;
const goldOnly = ref(false);
const goldCaseCount = computed(() => goldCasesStore.goldCases.length);
const visibleThreads = computed(() =>
	goldOnly.value
		? sessionsStore.threads.filter((thread) => goldCasesStore.stateFor(thread.id) === 'gold')
		: sessionsStore.threads,
);

async function loadRemainingGoldCases() {
	for (let page = 0; page < MAX_GOLD_FILTER_PAGES; page++) {
		if (
			!goldOnly.value ||
			!sessionsStore.nextCursor ||
			visibleThreads.value.length >= goldCaseCount.value
		) {
			return;
		}
		try {
			await sessionsStore.loadMore(projectId.value, agentId.value);
		} catch (error) {
			toast.showError(error, i18n.baseText('agentSessions.showError.load'));
			return;
		}
	}
}

function toggleGoldOnly() {
	goldOnly.value = !goldOnly.value;
	if (goldOnly.value) void loadRemainingGoldCases();
}

function openCompareModal() {
	uiStore.openModalWithData({
		name: AGENT_MODEL_COMPARISON_MODAL_KEY,
		data: { projectId: projectId.value, agentId: agentId.value },
	});
}

function openComparisons() {
	void router.push({
		name: AGENT_MODEL_COMPARISON_LIST_VIEW,
		params: { projectId: projectId.value, agentId: agentId.value },
	});
}

// A failed session cannot be a gold case.
function canMarkGoldCase(thread: AgentExecutionThread): boolean {
	return thread.status !== 'error';
}

async function onToggleGoldCase(thread: AgentExecutionThread) {
	const next = goldCasesStore.stateFor(thread.id) === 'gold' ? 'rejected' : 'gold';
	try {
		await goldCasesStore.setState(projectId.value, agentId.value, thread.id, next);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentSessions.goldCase.error.title'));
	}
}
const {
	flags: attentionFlags,
	flaggedSessionIds,
	count: flaggedSessionCount,
	dismiss: dismissFlags,
} = useAgentAttentionFlags(projectId, agentId);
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

const emptyMessageKey = computed(() => {
	if (goldOnly.value) return 'agentSessions.goldCase.filter.empty';
	return hasActiveFilters.value ? 'agentSessions.emptyWithFilters' : 'agentSessions.empty';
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

function onVisibilityChange() {
	// Refresh as soon as the user returns to the tab — auto-refresh is
	// throttled while the document is hidden, so a silent merge-refresh on
	// return closes the gap before the next interval tick without flashing
	// the load-more button or dropping paginated pages.
	if (document.visibilityState !== 'visible' || !sessionsStore.autoRefresh) return;
	if (!projectId.value || !agentId.value) return;
	void sessionsStore.refreshThreads(projectId.value, agentId.value);
}

onMounted(async () => {
	if (!props.manageStoreLifecycle) return;
	managesStoreLifecycle = true;
	document.addEventListener('visibilitychange', onVisibilityChange);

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

	document.removeEventListener('visibilitychange', onVisibilityChange);
	sessionsStore.stopAutoRefresh();
});

function formatDate(fullDate: string) {
	const { date, time } = convertToDisplayDate(fullDate);
	return `${date} ${time}`;
}

function formatDuration(ms: number): string {
	if (ms < 1000) return `${ms}ms`;
	const seconds = ms / 1000;
	return Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(1)}s`;
}

function statusColor(
	status: AgentSessionStatus,
): 'success' | 'danger' | 'warning' | 'secondary' | 'text-base' {
	if (status === 'succeeded') return 'success';
	if (status === 'error') return 'danger';
	if (status === 'awaiting') return 'secondary';
	if (status === 'running') return 'text-base';
	return 'warning';
}

function statusLabel(status: AgentSessionStatus): string {
	switch (status) {
		case 'running':
			return i18n.baseText('agentSessions.status.running');
		case 'succeeded':
			return i18n.baseText('agentSessions.status.succeeded');
		case 'error':
			return i18n.baseText('agentSessions.status.error');
		case 'cancelled':
			return i18n.baseText('agentSessions.status.cancelled');
		case 'interrupted':
			return i18n.baseText('agentSessions.status.interrupted');
		case 'awaiting':
			return i18n.baseText('agentSessions.status.awaiting');
	}
}

function originPresentation(thread: AgentExecutionThread): OriginPresentation {
	const rawSource = thread.source?.trim();
	const source = rawSource ? rawSource.toLowerCase() : undefined;

	if (thread.parentThreadId || source === 'subagent' || source === 'sub-agent') {
		return { icon: 'bot', label: i18n.baseText('agentSessions.origin.subAgent') };
	}
	if (thread.taskId || source === 'task') {
		return { icon: 'clock', label: i18n.baseText('agentSessions.origin.schedule') };
	}

	switch (source) {
		case 'instance-ai':
			return {
				icon: 'flask-conical',
				label: i18n.baseText('agentSessions.origin.instanceAi'),
			};
		case 'mcp':
			return { icon: 'flask-conical', label: i18n.baseText('agentSessions.origin.mcp') };
		case 'mcp_server':
			return { icon: 'mcp', label: i18n.baseText('agentSessions.origin.mcpServer') };
		case 'workflow':
			return { icon: 'workflow', label: i18n.baseText('agentSessions.origin.workflow') };
		case 'n8n_chat_production':
			return { icon: 'message-square', label: i18n.baseText(n8nChatOriginLabelKey()) };
		case 'webhook':
			return { icon: 'plug', label: i18n.baseText('agentSessions.origin.webhook') };
		case 'public_api':
			return { icon: 'plug', label: i18n.baseText('agentSessions.origin.publicApi') };
		case 'slack':
		case 'telegram':
		case 'linear':
		case 'discord':
		case 'teams':
			return { icon: source, label: source.charAt(0).toUpperCase() + source.slice(1) };
		case 'whatsapp':
			// The generic capitalize-first-letter above would produce "Whatsapp",
			// misspelling the brand name — WhatsApp has an internal capital.
			return { icon: source, label: 'WhatsApp' };
		case 'chat':
		case 'n8n_chat':
		case undefined:
			return { icon: 'flask-conical', label: i18n.baseText('agentSessions.origin.preview') };
		default:
			return {
				icon: 'plug',
				label: rawSource ? rawSource.charAt(0).toUpperCase() + rawSource.slice(1) : '',
			};
	}
}

function rowActions(thread: AgentExecutionThread): Array<ActionDropdownItem<string>> {
	const actions: Array<ActionDropdownItem<string>> = [];
	if (thread.status === 'running' && canStop.value) {
		actions.push({
			id: 'stop',
			label: i18n.baseText('agentSessions.stop'),
			icon: 'square',
			variant: 'destructive',
			disabled: stoppingSessionIds.value.has(thread.id),
		});
	}

	if (thread.parentThreadId && thread.parentAgentId) {
		actions.push({
			id: 'goToParentRun',
			label: i18n.baseText('agentSessions.goToParentRun'),
			icon: 'arrow-up-right',
		});
	}

	actions.push({
		id: 'delete',
		label: i18n.baseText('generic.delete'),
		icon: 'trash-2',
		divided: actions.length > 0,
	});

	return actions;
}

function onViewTrace(target: TraceTarget) {
	const routeTarget = {
		name: AGENT_SESSION_DETAIL_VIEW,
		params: {
			projectId: projectId.value,
			agentId: target.agentId,
			threadId: target.threadId,
		},
	};
	void router.push(routeTarget);
}

async function onAction(actionId: string, thread: AgentExecutionThread) {
	if (actionId === 'stop') {
		if (thread.status !== 'running') return;
		const targetProjectId = projectId.value;
		const targetAgentId = agentId.value;
		if (await stopSession(thread.id)) {
			await sessionsStore.refreshThreads(targetProjectId, targetAgentId);
		}
		return;
	}

	if (actionId === 'goToParentRun') {
		if (!thread.parentAgentId || !thread.parentThreadId) return;
		onViewTrace({
			agentId: thread.parentAgentId,
			threadId: thread.parentThreadId,
		});
		return;
	}

	if (actionId !== 'delete') return;

	const confirmed = await openAgentConfirmationModal({
		title: i18n.baseText('agentSessions.deleteConfirm.headline'),
		description: i18n.baseText('agentSessions.deleteConfirm.message'),
		isDestructive: true,
		confirmButtonText: i18n.baseText('agentSessions.deleteConfirm.confirmButtonText'),
		cancelButtonText: i18n.baseText('generic.cancel'),
	});

	if (confirmed !== MODAL_CONFIRM) return;

	try {
		await sessionsStore.deleteThread(projectId.value, agentId.value, thread.id);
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
	<div
		:class="[
			$style.wrapper,
			{ [$style.embedded]: props.embedded, [$style.standalone]: !props.embedded },
		]"
	>
		<div :class="$style.filters">
			<N8nCheckbox
				v-model="sessionsStore.autoRefresh"
				data-test-id="agent-sessions-auto-refresh-checkbox"
				:label="i18n.baseText('executionsList.autoRefresh')"
				@update:model-value="onAutoRefreshChange"
			/>
			<div :class="$style.toolbar">
				<N8nButton
					v-if="goldCaseEnabled"
					:variant="goldOnly ? 'outline' : 'ghost'"
					size="small"
					:class="{ [$style.goldFilterActive]: goldOnly }"
					:aria-pressed="goldOnly"
					data-test-id="agent-sessions-gold-filter"
					@click="toggleGoldOnly"
				>
					<AgentGoldMedalIcon :filled="goldOnly" />
					{{ i18n.baseText('agentSessions.goldCase.filter.label') }}
					<N8nText size="small" color="text-light">{{ goldCaseCount }}</N8nText>
				</N8nButton>
				<template v-if="comparisonEnabled">
					<N8nButton
						variant="ghost"
						size="small"
						data-test-id="agent-comparisons-link"
						@click="openComparisons"
					>
						{{ i18n.baseText('agentComparison.pastComparisons') }}
					</N8nButton>
					<N8nButton
						variant="outline"
						size="small"
						data-test-id="agent-compare-models"
						@click="openCompareModal"
					>
						{{ i18n.baseText('agentComparison.compareButton') }}
					</N8nButton>
				</template>
				<AgentSessionsFilter
					:model-value="sessionsStore.filters"
					@filter-changed="onFiltersChange"
				/>
			</div>
		</div>
		<AgentSessionFlagCard
			:count="flaggedSessionCount"
			:actions="flagCardActions"
			:has-assistant-enabled="hasAssistantEnabled"
			:has-sent-to-assistant="hasSentToAssistant"
			@fix-error="sendFlaggedSessionsToAssistant"
			@action="onFlagCardAction"
		/>
		<div :class="$style.tableContainer">
			<N8nTableBase :class="$style.sessionsTable">
				<tbody>
					<tr
						v-for="thread in visibleThreads"
						:key="thread.id"
						:class="$style.clickableRow"
						:data-status="thread.status"
						data-test-id="agent-session-list-item"
						@click="onViewTrace({ agentId, threadId: thread.id })"
					>
						<td v-if="goldCaseEnabled" :class="$style.goldCell" @click.stop>
							<AgentGoldCaseToggle
								v-if="canMarkGoldCase(thread)"
								variant="icon"
								:state="goldCasesStore.stateFor(thread.id)"
								@toggle="onToggleGoldCase(thread)"
							/>
						</td>
						<td :class="$style.titleCell">
							<button type="button" :class="$style.sessionOpen" data-test-id="agent-session-open">
								<span :class="$style.sessionTitleRow">
									<span :class="$style.sessionTitle" data-test-id="agent-session-title">
										{{ threadTitleOf(thread) }}
									</span>
									<span v-if="thread.status" :class="$style.statusRow">
										<N8nText
											:color="statusColor(thread.status)"
											size="small"
											data-testid="agent-session-status-indicator"
										>
											{{ statusLabel(thread.status) }}
										</N8nText>
										<N8nText
											v-if="thread.status !== 'running'"
											color="text-base"
											size="small"
											data-testid="agent-session-status-duration"
										>
											{{
												i18n.baseText('executionDetails.runningTimeFinished', {
													interpolate: { time: formatDuration(thread.totalDuration) },
												})
											}}
										</N8nText>
									</span>
								</span>
							</button>
						</td>
						<td :class="$style.originCell" data-test-id="agent-session-origin">
							<N8nBadge
								:leading-icon="originPresentation(thread).icon"
								data-test-id="agent-session-origin-pill"
							>
								{{ originPresentation(thread).label }}
							</N8nBadge>
						</td>
						<td :class="$style.dateCell" data-test-id="agent-session-updated-at">
							{{ formatDate(thread.updatedAt) }}
						</td>
						<td :class="$style.tokenCell" data-test-id="agent-session-token-usage">
							{{ (thread.totalPromptTokens + thread.totalCompletionTokens).toLocaleString() }}t
						</td>
						<td :class="$style.actionCell" @click.stop>
							<div :class="$style.actionGroup">
								<N8nActionDropdown
									:items="rowActions(thread)"
									activator-icon="ellipsis"
									data-test-id="agent-session-actions"
									@select="onAction($event, thread)"
								/>
							</div>
						</td>
					</tr>
					<template v-if="sessionsStore.loading && !sessionsStore.threads.length">
						<tr v-for="item in 5" :key="item" :class="$style.skeletonRow">
							<td v-for="col in columnCount" :key="col">
								<ElSkeletonItem />
							</td>
						</tr>
					</template>
					<tr v-if="!sessionsStore.loading && !visibleThreads.length" :class="$style.lastRow">
						<td :colspan="columnCount" style="text-align: center; padding: var(--spacing--lg)">
							<template v-if="!visibleThreads.length && !sessionsStore.loading">
								<div :class="$style.emptyState">
									<span data-test-id="agent-sessions-empty">
										{{ i18n.baseText(emptyMessageKey) }}
									</span>
									<span
										v-if="!hasActiveFilters && !goldOnly"
										:class="$style.emptyStateDescription"
										data-test-id="agent-sessions-empty-description"
									>
										{{ i18n.baseText('agentSessions.emptyDescription') }}
									</span>
								</div>
							</template>
						</td>
					</tr>
					<tr :class="$style.lastRow" v-if="sessionsStore.nextCursor">
						<td :colspan="columnCount">
							<N8nButton
								icon="refresh-cw"
								variant="ghost"
								:title="i18n.baseText('agentSessions.loadMore')"
								:label="i18n.baseText('agentSessions.loadMore')"
								:loading="sessionsStore.loading"
								data-test-id="agent-sessions-load-more"
								@click="loadMore()"
							/>
						</td>
					</tr>
				</tbody>
			</N8nTableBase>
		</div>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;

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
}

.embedded {
	height: auto;
	padding: 0;
	overflow-y: visible;
}

// The standalone route has no builder around it, so it keeps the width of the other list pages.
.standalone {
	width: 100%;
	max-width: var(--content-container--width);
	margin-inline: auto;
	box-sizing: border-box;
}

.goldFilterActive {
	color: var(--color--warning);
}

.tableContainer {
	width: 100%;
	min-width: 0;
	container: sessions / inline-size;
	overflow-x: auto;
	scrollbar-width: thin;
	scrollbar-color: var(--border-color) transparent;
}

.sessionsTable {
	width: 100%;
	height: auto;
	border-collapse: separate;
	border-spacing: 0;
	font-size: var(--font-size--sm);
	white-space: nowrap;

	td {
		height: var(--height--3xl);
		padding: 0 var(--spacing--xs);
		border-bottom: 0;
		vertical-align: middle;
	}

	td:first-child {
		padding-left: var(--spacing--sm);
	}

	td:last-child {
		padding-right: var(--spacing--sm);
	}
}

.filters {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
}

.toolbar {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}

.goldCell {
	width: 1%;
	min-width: var(--spacing--2xl);
}

.titleCell {
	width: 46%;
	min-width: var(--spacing--3xl);
	max-width: 0;
}

.sessionTitle {
	display: block;
	max-width: 100%;
	overflow: hidden;
	color: var(--text-color);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--bold);
	text-overflow: ellipsis;
	white-space: nowrap;
}

.sessionTitleRow {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.statusRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	flex: 0 0 auto;
}

.sessionOpen {
	@include focus.focus-visible-ring-offset;

	display: block;
	width: 100%;
	padding: 0;
	border: 0;
	color: inherit;
	background: transparent;
	font: inherit;
	text-align: left;
	appearance: none;
	cursor: pointer;
}

.originCell,
.dateCell,
.tokenCell {
	width: 1%;
	white-space: nowrap;
}

.originPill {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	padding: var(--spacing--5xs) var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--xl);
	color: var(--text-color);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--sm);
	white-space: nowrap;
}

.dateCell,
.tokenCell {
	color: var(--text-color--subtler);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
}

.actionCell {
	width: 1%;
	min-width: var(--spacing--2xl);
	color: var(--text-color--subtler);
	white-space: nowrap;
}

.actionGroup {
	display: inline-flex;
	align-items: center;
	justify-content: flex-end;
	gap: var(--spacing--4xs);
}

.sessionsTable .clickableRow {
	background-color: var(--execution-card--color--background);
	cursor: pointer;

	td {
		color: var(--text-color--subtler);
	}

	.titleCell {
		border-left: var(--spacing--4xs) var(--border-style)
			var(--execution-card--border-color--unknown);
	}

	.actionCell {
		text-align: right;
	}

	&[data-status='succeeded'] .titleCell {
		border-left-color: var(--execution-card--border-color--success);
	}

	&[data-status='error'] .titleCell {
		border-left-color: var(--execution-card--border-color--error);
	}

	&[data-status='cancelled'] .titleCell,
	&[data-status='interrupted'] .titleCell {
		border-left-color: var(--border-color--warning);
	}

	&[data-status='awaiting'] .titleCell {
		border-left-color: var(--color--secondary);
	}

	&:hover {
		background-color: var(--execution-card--color--background--hover);
	}
}

.sessionsTable .skeletonRow {
	background-color: var(--execution-card--color--background);
}

.sessionsTable .lastRow {
	background-color: transparent;

	td {
		height: var(--height--2xl);
		text-align: center;
	}

	td button {
		margin: 0 auto;
	}

	&:hover {
		background-color: transparent;
	}
}

.emptyState {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--4xs);
	text-align: center;
}

.emptyStateDescription {
	max-width: 100%;
	color: var(--text-color--subtler);
	white-space: normal;
}

// No token covers the width needed by this five-column table.
@container sessions (max-width: 44rem) {
	.wrapper .sessionsTable table,
	.wrapper .sessionsTable tbody {
		display: block;
		width: 100%;
	}

	.wrapper .sessionsTable .clickableRow {
		display: grid;
		grid-template-areas:
			'title action'
			'origin origin'
			'date token';
		grid-template-columns: minmax(0, 1fr) auto;
		gap: var(--spacing--3xs) var(--spacing--xs);
		padding: var(--spacing--xs);
		border-left: var(--spacing--4xs) var(--border-style)
			var(--execution-card--border-color--unknown);

		&[data-status='succeeded'] {
			border-left-color: var(--execution-card--border-color--success);
		}

		&[data-status='error'] {
			border-left-color: var(--execution-card--border-color--error);
		}

		&[data-status='cancelled'],
		&[data-status='interrupted'] {
			border-left-color: var(--border-color--warning);
		}

		&[data-status='awaiting'] {
			border-left-color: var(--color--secondary);
		}

		td {
			display: block;
			width: auto;
			min-width: 0;
			height: auto;
			padding: 0;
		}

		.titleCell {
			grid-area: title;
			max-width: none;
			border-left: 0;
		}

		.originCell {
			grid-area: origin;
			overflow: hidden;
		}

		.dateCell {
			grid-area: date;
		}

		.tokenCell {
			grid-area: token;
			text-align: right;
		}

		.actionCell {
			grid-area: action;
		}
	}

	.wrapper .sessionsTable .skeletonRow,
	.wrapper .sessionsTable .lastRow {
		display: block;

		td {
			display: block;
			width: 100%;
		}
	}

	// A block td treats `height` as fixed, not as a minimum like a table cell does.
	// Let the two-line empty state grow instead of being clipped.
	.wrapper .sessionsTable .lastRow td {
		height: auto;
		min-height: var(--height--2xl);
	}

	.wrapper .sessionsTable .skeletonRow td:not(:first-child) {
		display: none;
	}
}
</style>
