<script setup lang="ts">
import { RouterLink } from 'vue-router';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import {
	N8nDropdownMenu,
	N8nIconButton,
	N8nBadge,
	N8nText,
	N8nSpinner,
	N8nIcon,
	N8nTooltip,
	N8nVisuallyHidden,
} from '@n8n/design-system';
import type { DropdownMenuItemProps, IconColor, IconName } from '@n8n/design-system';
import type { AgentExecutionThread, AgentSessionStatus } from '../composables/useAgentThreadsApi';
import { n8nChatOriginLabelKey } from '@/features/agents/composables/useAgentsN8nChatVariantC';
import { AGENT_SESSION_DETAIL_VIEW } from '../constants';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { formatTokenCount } from '../utils/token-count';
import {
	formatWakeTimestamp,
	formatWakeupStatusLabel,
	useRelativeTimestamp,
} from '../utils/relative-time';
import { useThreadTitle } from '../utils/thread-title';
import { resolveToolNameForDisplay } from '../utils/toolDisplayName';
import type { SessionTreeRow } from '../utils/session-tree';
import { formatDuration } from '../session-timeline.utils';

type OriginPresentation = { icon: IconName; label: string };
const props = defineProps<{
	row: SessionTreeRow;
	projectId: string;
	agentId: string;
	actions: Array<DropdownMenuItemProps<string>>;
	reasoningLabel?: BaseTextKey;
	/** The session is one of the agent's examples. */
	isExample?: boolean;
	/** The row shows the example toggle: a thumbs up that marks the session as an example. */
	canToggleExample?: boolean;
}>();
const emit = defineEmits<{
	action: [actionId: string];
	toggleExample: [];
}>();
const i18n = useI18n();
const threadTitleOf = useThreadTitle();
const formatRelativeDate = useRelativeTimestamp();

function formatDateTooltip(thread: AgentExecutionThread): string {
	const { date, time } = convertToDisplayDate(thread.updatedAt);
	const dateLabel = `${date} ${time.slice(0, 5)}`;
	if (!thread.status || thread.status === 'running') return dateLabel;
	const duration = formatDuration(thread.totalDuration);
	return duration ? `${dateLabel} • ${duration}` : dateLabel;
}

function getTotalTokens(thread: AgentExecutionThread): number {
	return thread.totalPromptTokens + thread.totalCompletionTokens;
}

function formatTokenTooltip(thread: AgentExecutionThread): string {
	return `${getTotalTokens(thread).toLocaleString()}t • $${thread.totalCost.toFixed(4)}`;
}

function getStatusIcon(status: AgentSessionStatus): IconName {
	switch (status) {
		case 'succeeded':
			return 'circle-check';
		case 'error':
			return 'circle-alert';
		case 'cancelled':
			return 'circle-x';
		case 'interrupted':
			return 'circle-pause';
		default:
			return 'circle';
	}
}

function getStatusIconColor(status: AgentSessionStatus): IconColor {
	switch (status) {
		case 'succeeded':
			return 'success';
		case 'error':
			return 'danger';
		case 'awaiting':
			return 'secondary';
		case 'cancelled':
		case 'interrupted':
			return 'text-xlight';
		default:
			return 'text-base';
	}
}

function wakeBadgeLabel(iso: string): string {
	return formatWakeupStatusLabel(iso, i18n, new Date(), { pending: true });
}

function failureMessage(thread: AgentExecutionThread): string {
	if (thread.status !== 'error') return '';
	return thread.failureSummary?.latest.message ?? '';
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

function rowTitle(thread: AgentExecutionThread): string {
	const activity = thread.status === 'running' ? thread.latestActivity : null;
	if (!activity) return threadTitleOf(thread);

	if (activity.type === 'tool-call') {
		return (
			activity.displayName ||
			resolveToolNameForDisplay(activity.toolName, i18n) ||
			threadTitleOf(thread)
		);
	}

	return activity.type === 'reasoning'
		? i18n.baseText(props.reasoningLabel ?? 'ai.thinking.active')
		: i18n.baseText('agentSessions.activity.responding');
}

function originPresentation(thread: AgentExecutionThread): OriginPresentation {
	const rawSource = thread.source?.trim();
	const source = rawSource?.toLowerCase() || undefined;

	if (thread.parentThreadId || source === 'subagent' || source === 'sub-agent') {
		return { icon: 'bot', label: i18n.baseText('agentSessions.origin.subAgent') };
	}
	if (thread.taskId || source === 'task') {
		return { icon: 'clock', label: i18n.baseText('agentSessions.origin.schedule') };
	}

	switch (source) {
		case 'instance-ai':
			return {
				icon: 'n8n-assistant',
				label: i18n.baseText('agentSessions.origin.instanceAi'),
			};
		case 'mcp':
			return { icon: 'flask-conical', label: i18n.baseText('agentSessions.origin.mcp') };
		case 'mcp_server':
			return { icon: 'mcp', label: i18n.baseText('agentSessions.origin.mcpServer') };
		case 'workflow':
			return { icon: 'workflow', label: i18n.baseText('agentSessions.origin.workflow') };
		case 'n8n_chat_production':
			return { icon: 'message-circle', label: i18n.baseText(n8nChatOriginLabelKey()) };
		case 'webhook':
			return { icon: 'plug', label: i18n.baseText('agentSessions.origin.webhook') };
		case 'public_api':
			return { icon: 'plug', label: i18n.baseText('agentSessions.origin.publicApi') };
		case 'slack':
			return { icon: source, label: i18n.baseText('agentSessions.origin.slack') };
		case 'telegram':
			return { icon: source, label: i18n.baseText('agentSessions.origin.telegram') };
		case 'linear':
			return { icon: source, label: i18n.baseText('agentSessions.origin.linear') };
		case 'discord':
			return { icon: source, label: i18n.baseText('agentSessions.origin.discord') };
		case 'teams':
			return { icon: source, label: i18n.baseText('agentSessions.origin.teams') };
		case 'whatsapp':
			return { icon: source, label: i18n.baseText('agentSessions.origin.whatsapp') };
		// The backend uses 'chat' and 'n8n_chat' for Test sessions. Published n8n Chat uses 'n8n_chat_production'.
		case 'chat':
		case 'n8n_chat':
		case 'preview':
		case undefined:
			return { icon: 'flask-conical', label: i18n.baseText('agentSessions.origin.preview') };
		default:
			return {
				icon: 'plug',
				label: rawSource ? rawSource.charAt(0).toUpperCase() + rawSource.slice(1) : '',
			};
	}
}
</script>

<template>
	<li
		:class="$style.listRow"
		:data-status="row.thread.status"
		:data-depth="row.depth"
		data-test-id="agent-session-list-item"
	>
		<div :class="$style.sessionContent">
			<div :class="$style.listStart">
				<div
					v-if="row.depth > 0"
					:class="$style.rail"
					aria-hidden="true"
					data-test-id="agent-session-rail"
				>
					<svg
						v-for="(continues, level) in row.guides"
						:key="level"
						:class="$style.railCell"
						:data-continues="continues"
						data-test-id="agent-session-rail-guide"
						viewBox="0 0 24 40"
						preserveAspectRatio="none"
					>
						<path v-if="continues" d="M12 0 V40" />
					</svg>
					<svg
						:class="$style.railCell"
						:data-branch="row.isLast ? 'last' : 'middle'"
						data-test-id="agent-session-rail-branch"
						viewBox="0 0 24 40"
						preserveAspectRatio="none"
					>
						<path
							:d="row.isLast ? 'M12 0 V14 Q12 20 18 20 H24' : 'M12 0 V40 M12 14 Q12 20 18 20 H24'"
						/>
					</svg>
				</div>
				<div :class="$style.listIconContainer">
					<svg
						v-if="row.hasChildren"
						:class="$style.railStub"
						data-test-id="agent-session-rail-stub"
						viewBox="0 0 24 10"
						preserveAspectRatio="none"
						aria-hidden="true"
					>
						<path d="M12 0 V10" />
					</svg>
					<N8nSpinner
						v-if="
							row.thread.status === 'running' ||
							(row.thread.status === 'awaiting' && row.thread.nextWakeAt)
						"
						:aria-label="statusLabel(row.thread.status)"
						size="medium"
						data-testid="agent-session-status-indicator"
					/>
					<N8nTooltip
						v-else-if="row.thread.status"
						:content="failureMessage(row.thread)"
						:disabled="!failureMessage(row.thread)"
						placement="top"
					>
						<N8nIcon
							:icon="getStatusIcon(row.thread.status)"
							:color="getStatusIconColor(row.thread.status)"
							:aria-label="statusLabel(row.thread.status)"
							size="medium"
							data-testid="agent-session-status-indicator"
						/>
					</N8nTooltip>
				</div>
				<RouterLink
					:class="$style.sessionLink"
					:to="{
						name: AGENT_SESSION_DETAIL_VIEW,
						params: { projectId, agentId, threadId: row.thread.id },
					}"
				>
					<div v-if="row.thread.status === 'running'" :class="$style.activityLabel">
						<Transition
							type="transition"
							:enter-active-class="$style.labelEnterActive"
							:leave-active-class="$style.labelLeaveActive"
							:enter-from-class="$style.labelEnterFrom"
							:leave-to-class="$style.labelLeaveTo"
						>
							<N8nText
								:key="rowTitle(row.thread)"
								step="sm"
								color="text-dark"
								:class="[$style.activityWord, $style.shimmer]"
								bold
							>
								{{ rowTitle(row.thread) }}
							</N8nText>
						</Transition>
					</div>
					<N8nTooltip
						v-else
						as-child
						:content="failureMessage(row.thread)"
						:disabled="!failureMessage(row.thread)"
						placement="top"
					>
						<N8nText
							:class="$style.sessionTitle"
							step="sm"
							color="text-dark"
							bold
							data-test-id="agent-session-title"
						>
							{{ threadTitleOf(row.thread) }}
						</N8nText>
					</N8nTooltip>
				</RouterLink>
				<template v-if="row.thread.status === 'awaiting' && row.thread.nextWakeAt">
					<N8nText step="sm" color="text-light" :class="$style.wakeSeparator" aria-hidden="true">
						-
					</N8nText>
					<N8nTooltip :content="formatWakeTimestamp(row.thread.nextWakeAt)" placement="top">
						<N8nText
							step="sm"
							color="text-light"
							:class="$style.wakeLabel"
							data-test-id="agent-session-wake-label"
						>
							{{ wakeBadgeLabel(row.thread.nextWakeAt) }}
							<N8nVisuallyHidden
								>({{ formatWakeTimestamp(row.thread.nextWakeAt) }})</N8nVisuallyHidden
							>
						</N8nText>
					</N8nTooltip>
				</template>
			</div>
			<div v-if="row.thread.status !== 'running'" :class="$style.listEnd">
				<N8nTooltip
					v-if="canToggleExample"
					:content="
						i18n.baseText(
							isExample ? 'agentSessions.example.tooltip' : 'agentSessions.example.action.mark',
						)
					"
					placement="top"
				>
					<button
						type="button"
						:class="[$style.exampleToggle, { [$style.exampleOn]: isExample }]"
						:aria-pressed="isExample ? 'true' : 'false'"
						:aria-label="i18n.baseText('agentSessions.example.action.mark')"
						data-test-id="agent-session-example-toggle"
						data-attr="agent-session-example-toggle"
						@click="emit('toggleExample')"
					>
						<N8nIcon icon="thumbs-up" size="small" />
					</button>
				</N8nTooltip>
				<N8nBadge
					:leading-icon="originPresentation(row.thread).icon"
					data-test-id="agent-session-origin-pill"
				>
					{{ originPresentation(row.thread).label }}
				</N8nBadge>
				<N8nTooltip :content="formatDateTooltip(row.thread)" placement="top">
					<N8nText step="sm" bold color="text-light" data-test-id="agent-session-updated-at">
						{{ formatRelativeDate(row.thread.updatedAt) }}
						<N8nVisuallyHidden>({{ formatDateTooltip(row.thread) }})</N8nVisuallyHidden>
					</N8nText>
				</N8nTooltip>
				<N8nTooltip :content="formatTokenTooltip(row.thread)" placement="top">
					<N8nText step="sm" bold color="text-light" data-test-id="agent-session-token-usage">
						{{ formatTokenCount(getTotalTokens(row.thread)) }}
						<N8nVisuallyHidden>({{ formatTokenTooltip(row.thread) }})</N8nVisuallyHidden>
					</N8nText>
				</N8nTooltip>
			</div>
		</div>
		<div :class="$style.actionGroup">
			<N8nDropdownMenu placement="bottom-end" :items="actions" @select="emit('action', $event)">
				<template #trigger>
					<N8nIconButton
						icon="ellipsis"
						variant="ghost"
						size="small"
						:aria-label="i18n.baseText('agentSessions.actions')"
						data-test-id="agent-session-actions"
					/>
				</template>
			</N8nDropdownMenu>
		</div>
	</li>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;
@use '@n8n/design-system/css/mixins/motion' as motion;
@use '@n8n/design-system/css/mixins/utils' as utils;

.listRow {
	/** Gap between the rail, status icon and title. The rail geometry depends on it. */
	--n8n-agent-session-list-start-gap: var(--spacing--2xs);
	/** Rails extend over this border so lines join across rows. */
	--n8n-agent-session-list-row-border-width: 1px;

	position: relative;
	isolation: isolate;
	display: flex;
	align-items: stretch;
	border: var(--n8n-agent-session-list-row-border-width) solid transparent;
	border-radius: var(--radius);

	&:hover:not(:has(.actionGroup:hover)) {
		background-color: var(--background--hover);
	}

	&:has(.sessionLink:focus-visible) {
		@include focus.focus-ring-with-border;
	}
}

.sessionContent {
	display: flex;
	flex: 1;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	min-width: 0;
	padding-inline-start: var(--spacing--xs);
	height: var(--height--2xl);
}

.sessionLink {
	display: flex;
	align-items: center;
	min-width: 0;
	color: inherit;
	text-decoration: none;
	outline: 0;

	/** Extend the native link without putting the row controls inside it. */
	&::after {
		content: '';
		position: absolute;
		inset: 0;
		z-index: 1;
		border-radius: inherit;
	}
}

.listStart,
.listEnd {
	display: flex;
	align-items: center;
	gap: var(--n8n-agent-session-list-start-gap, var(--spacing--2xs));
}

.listStart {
	flex: 1;
	min-width: 0;
	max-width: 65%;
	align-self: stretch;
}

// The example toggle: a quiet outlined circle. Once the session is an example, a light fill, a
// stronger ring and a dark icon: lighter than a solid disc next to the outlined origin pills.
.exampleToggle {
	display: inline-flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	width: var(--height--sm);
	height: var(--height--sm);
	padding: 0;
	border: var(--border);
	border-radius: 50%;
	background: var(--background--surface);
	color: var(--text-color--subtle);
	cursor: pointer;
	transition-property: background-color, border-color, color;
	transition-duration: var(--duration--snappy);
	transition-timing-function: var(--easing--ease-out);

	&:hover {
		border-color: var(--border-color--strong);
		color: var(--text-color);
	}

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}
}

.exampleOn,
.exampleOn:hover {
	border-color: var(--border-color--strong);
	background: var(--background--active);
	color: var(--text-color);
}

.sessionTitle {
	/** Keep the tooltip trigger above the stretched row link. */
	position: relative;
	z-index: 2;
	min-width: 0;
	@include utils.utils-ellipsis;
}

.wakeSeparator,
.wakeLabel {
	position: relative;
	z-index: 2;
	flex-shrink: 0;
	white-space: nowrap;
}

.wakeLabel {
	font-variant-numeric: tabular-nums;
}

.listEnd {
	position: relative;
	z-index: 2;
	flex-shrink: 0;
	white-space: nowrap;
	justify-content: flex-end;
	gap: var(--spacing--sm);
	font-variant-numeric: tabular-nums;
}

/**
 * Each rail cell is one indent step wide: icon width plus the row gap.
 * Half-gap negative margins put the cell centre line under the parent's status icon.
 */
.rail {
	--rail-cell-width: calc(var(--height--2xs) + var(--n8n-agent-session-list-start-gap));

	display: flex;
	align-self: stretch;
	flex-shrink: 0;
	margin-inline: calc(var(--n8n-agent-session-list-start-gap) / -2);
	margin-block: calc(-1 * var(--n8n-agent-session-list-row-border-width));
}

.railCell,
.railStub {
	fill: none;
	stroke: var(--border-color);
	stroke-width: 1px;
	overflow: visible;

	path {
		vector-effect: non-scaling-stroke;
	}
}

.railCell {
	width: var(--rail-cell-width);
	height: 100%;
}

.railStub {
	position: absolute;
	top: 100%;
	left: 0;
	width: 100%;
	height: calc(
		(var(--height--2xl) - var(--height--2xs)) / 2 + var(--n8n-agent-session-list-row-border-width)
	);
}

.listIconContainer {
	position: relative;
	z-index: 2;
	flex-shrink: 0;
	display: grid;
	place-items: center;
	width: var(--height--2xs);
	height: var(--height--2xs);
}

.actionGroup {
	display: inline-flex;
	align-items: center;
	justify-content: flex-end;
	padding-inline: var(--spacing--3xs);
	min-width: var(--height--xl);
	flex-shrink: 0;
	position: relative;
	z-index: 2;
}

.activityLabel {
	display: grid;
	overflow-y: hidden;
}

.activityWord {
	grid-area: 1 / 1;
}

.labelEnterActive,
.labelLeaveActive {
	transition:
		opacity var(--duration--snappy) var(--easing--ease-out),
		transform var(--duration--snappy) var(--easing--ease-out),
		filter var(--duration--snappy) var(--easing--ease-out);

	@include motion.reduced-motion;
}

.labelEnterFrom,
.labelLeaveTo {
	opacity: 0;
	filter: blur(var(--spacing--3xs));
}

.labelEnterFrom {
	transform: translateY(var(--spacing--2xs));
}

.labelLeaveTo {
	transform: translateY(calc(-1 * var(--spacing--2xs)));
}

.shimmer {
	--animation--shimmer--background: var(--text-color);
	--animation--shimmer--foreground: var(--text-color--subtler);
	--animation--shimmer--duration: calc(var(--duration--slowest) * 2);
	@include motion.shimmer;
}
</style>
