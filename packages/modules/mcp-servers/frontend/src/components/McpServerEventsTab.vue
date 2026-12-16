<script setup lang="ts">
import type {
	McpServerEventOccurrenceResponse,
	McpServerEventSubscriptionResponse,
	McpServerPerson,
	McpServerResponse,
} from '@n8n/api-types';
import { useClipboard } from '@n8n/composables/useClipboard';
import {
	N8nAvatar,
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nEmptyState,
	N8nIcon,
	N8nLink,
	N8nLoading2,
	N8nPagination,
	N8nSelect2,
	N8nText,
	N8nTimeAgo,
	N8nTooltip,
} from '@n8n/design-system';
import { N8nDataTableServer, type TableHeader } from '@n8n/design-system/legacy';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { computed, ref, useId } from 'vue';
import { useRouter } from 'vue-router';

import { ALL_EVENTS, useMcpServerEventsFeed } from '../composables/useMcpServerEventsFeed';
import { personDisplayName } from '../utils/mcp-server-events';
import McpServerEventJson from './McpServerEventJson.vue';

// The Events tab of a server: who subscribes now, and what happened. Both parts read the server
// again on a timer, so the tab shows an event a moment after it happens.
const props = defineProps<{
	server: McpServerResponse;
}>();

const i18n = useI18n();
const router = useRouter();
const { copy, copied } = useClipboard();
const baseId = useId();

const feed = useMcpServerEventsFeed(
	() => props.server.projectId,
	() => props.server.id,
);

const subscriptions = computed(() => feed.subscriptions.value ?? []);
const occurrences = computed(() => feed.occurrences.value?.items ?? []);
const total = computed(() => feed.occurrences.value?.total ?? 0);
const filtered = computed(() => feed.eventName.value !== ALL_EVENTS);
/** The occurrences whose payload shows in full. */
const expandedIds = ref(new Set<number>());
/** The occurrence whose payload the builder copied last. */
const copiedId = ref<number | null>(null);

// The widths add up to a little less than the width of the tab, so the table does not scroll.
// The table gives the space that is left to all columns in proportion. The client name, the
// arguments, and the time can have two lines.
const subscriptionHeaders = computed<Array<TableHeader<McpServerEventSubscriptionResponse>>>(() => [
	{
		title: i18n.baseText('mcpServers.events.subscriptions.column.person'),
		key: 'person',
		disableSort: true,
		width: 156,
	},
	{
		title: i18n.baseText('mcpServers.events.subscriptions.column.client'),
		key: 'clientName',
		disableSort: true,
		width: 168,
	},
	{
		title: i18n.baseText('mcpServers.events.subscriptions.column.event'),
		key: 'eventName',
		disableSort: true,
		width: 180,
	},
	{
		title: i18n.baseText('mcpServers.events.subscriptions.column.mode'),
		key: 'mode',
		disableSort: true,
		width: 92,
	},
	{
		title: i18n.baseText('mcpServers.events.subscriptions.column.since'),
		key: 'since',
		disableSort: true,
		width: 100,
	},
	{
		title: i18n.baseText('mcpServers.events.subscriptions.column.delivered'),
		key: 'deliveredCount',
		disableSort: true,
		width: 84,
	},
]);

const eventNameOptions = computed(() => {
	// A name can be in the filter after the builder removed its event type.
	const names = new Set(feed.eventNames.value);
	if (filtered.value) names.add(feed.eventName.value);
	return [
		{ value: ALL_EVENTS, label: i18n.baseText('mcpServers.events.log.filter.all') },
		...[...names].sort().map((name) => ({ value: name, label: name })),
	];
});

// The Time column is narrow, so the time has 24 hours and no "AM" or "PM".
const timeFormat = new Intl.DateTimeFormat(undefined, {
	hour: '2-digit',
	minute: '2-digit',
	second: '2-digit',
	hourCycle: 'h23',
});
const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
	dateStyle: 'medium',
	timeStyle: 'medium',
});

function formatTime(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : timeFormat.format(date);
}

/** The day of an occurrence that is not of today, for the line below its time. */
function formatDay(iso: string): string | null {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return null;
	return new Date().toDateString() === date.toDateString() ? null : dayFormat.format(date);
}

function formatDateTime(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : dateTimeFormat.format(date);
}

function displayName(person: McpServerPerson | null): string {
	return personDisplayName(person, i18n.baseText('mcpServers.connections.unknownPerson'));
}

/** The arguments of a subscription as text, for example `severity = critical`. */
function argumentTags(subscription: McpServerEventSubscriptionResponse): string[] {
	return Object.entries(subscription.arguments).map(
		([key, value]) => `${key} = ${typeof value === 'string' ? value : JSON.stringify(value)}`,
	);
}

/** A built-in event can come from an execution too, for example `workflow.failed`. */
function executionHref(occurrence: McpServerEventOccurrenceResponse): string | null {
	if (occurrence.source === 'test' || !occurrence.workflowId || !occurrence.executionId) {
		return null;
	}
	return router.resolve({
		name: VIEWS.EXECUTION_PREVIEW,
		params: { workflowId: occurrence.workflowId, executionId: occurrence.executionId },
	}).href;
}

/** The text of the Source column: the workflow, or "n8n" with the workflow when there is one. */
function sourceLabel(occurrence: McpServerEventOccurrenceResponse): string {
	if (occurrence.source === 'builtin') {
		return occurrence.workflowName
			? i18n.baseText('mcpServers.events.log.source.builtinWorkflow', {
					interpolate: { name: occurrence.workflowName },
				})
			: i18n.baseText('mcpServers.events.log.source.builtin');
	}
	return occurrence.workflowName ?? i18n.baseText('mcpServers.events.log.source.workflow');
}

function recipientsLabel(occurrence: McpServerEventOccurrenceResponse): string {
	const recipients = occurrence.recipients;
	if (recipients === null) return i18n.baseText('mcpServers.events.log.recipients.everyone');
	if (recipients.length === 0) return i18n.baseText('mcpServers.events.log.recipients.nobody');
	const [first, ...others] = recipients.map(displayName);
	return others.length === 0
		? first
		: i18n.baseText('mcpServers.events.log.recipients.more', {
				interpolate: { name: first, count: String(others.length) },
			});
}

function recipientNames(occurrence: McpServerEventOccurrenceResponse): string[] {
	return (occurrence.recipients ?? []).map(displayName);
}

function toggle(id: number) {
	const next = new Set(expandedIds.value);
	if (!next.delete(id)) next.add(id);
	expandedIds.value = next;
}

/** A click on the row opens the payload. A click on a link or a button in the row does not. */
function onRowClick(event: MouseEvent, id: number) {
	if (event.target instanceof Element && event.target.closest('a, button')) return;
	// The builder selects text in the row to copy it.
	if (window.getSelection()?.toString()) return;
	toggle(id);
}

async function onCopy(occurrence: McpServerEventOccurrenceResponse) {
	copiedId.value = occurrence.id;
	await copy(JSON.stringify(occurrence.data, null, 2));
}

/** The clipboard keeps `copied` true for a moment, so the button shows "Copied" for a moment. */
function isCopied(id: number): boolean {
	return copied.value && copiedId.value === id;
}

function onEventName(value: string | number | undefined) {
	if (typeof value === 'string') feed.setEventName(value);
}

defineExpose({ reload: async () => await feed.load() });
</script>

<template>
	<div :class="$style.tab" data-test-id="mcp-server-events">
		<section :class="$style.section" data-test-id="mcp-server-event-subscriptions">
			<header :class="$style.sectionHeader">
				<div :class="$style.sectionTitle">
					<span
						:class="[$style.pulse, { [$style.pulseOn]: subscriptions.length > 0 }]"
						aria-hidden="true"
					/>
					<N8nText tag="h2" bold color="text-dark">
						{{ i18n.baseText('mcpServers.events.subscriptions.title') }}
					</N8nText>
					<N8nBadge
						v-if="feed.subscriptions.value"
						variant="subtle"
						size="small"
						data-test-id="mcp-server-event-subscriptions-count"
					>
						{{ subscriptions.length }}
					</N8nBadge>
				</div>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.events.subscriptions.description') }}
				</N8nText>
			</header>

			<N8nLoading2
				v-if="!feed.subscriptions.value && !feed.subscriptionsLoadFailed.value"
				:rows="2"
			/>
			<div
				v-else-if="!feed.subscriptions.value"
				:class="$style.placeholder"
				data-test-id="mcp-server-event-subscriptions-error"
			>
				<N8nIcon icon="triangle-alert" :size="16" />
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.events.subscriptions.loadError') }}
				</N8nText>
			</div>
			<div
				v-else-if="subscriptions.length === 0"
				:class="$style.placeholder"
				data-test-id="mcp-server-event-subscriptions-empty"
			>
				<N8nIcon icon="rss" :size="16" />
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.events.subscriptions.empty') }}
				</N8nText>
			</div>
			<N8nDataTableServer
				v-else
				:headers="subscriptionHeaders"
				:items="subscriptions"
				:items-length="subscriptions.length"
				:pagination="false"
				item-value="id"
				data-test-id="mcp-server-event-subscriptions-table"
			>
				<template #[`item.person`]="{ item }">
					<div :class="$style.person" data-test-id="mcp-server-event-subscription-person">
						<N8nAvatar
							:first-name="item.person?.firstName ?? undefined"
							:last-name="item.person?.lastName ?? undefined"
							size="small"
						/>
						<div :class="$style.personText">
							<N8nText bold size="small" :class="$style.truncate">
								{{ displayName(item.person) }}
							</N8nText>
							<N8nText
								v-if="item.person?.email && item.person.email !== displayName(item.person)"
								size="small"
								color="text-light"
								:class="$style.truncate"
							>
								{{ item.person.email }}
							</N8nText>
						</div>
					</div>
				</template>
				<template #[`item.clientName`]="{ item }">
					<N8nText
						size="small"
						:class="$style.wrap"
						data-test-id="mcp-server-event-subscription-client"
					>
						{{ item.clientName }}
					</N8nText>
				</template>
				<template #[`item.eventName`]="{ item }">
					<div :class="$style.subscriptionEvent">
						<N8nText
							size="small"
							bold
							:class="[$style.eventName, $style.truncate]"
							data-test-id="mcp-server-event-subscription-event"
						>
							{{ item.eventName }}
						</N8nText>
						<div v-if="argumentTags(item).length > 0" :class="$style.tags">
							<N8nBadge
								v-for="tag in argumentTags(item)"
								:key="tag"
								variant="subtle"
								size="xsmall"
								:class="$style.tag"
								data-test-id="mcp-server-event-subscription-argument"
							>
								{{ tag }}
							</N8nBadge>
						</div>
					</div>
				</template>
				<template #[`item.mode`]="{ item }">
					<N8nBadge
						:variant="item.mode === 'push' ? 'success' : 'subtle'"
						size="small"
						data-test-id="mcp-server-event-subscription-mode"
					>
						{{
							item.mode === 'push'
								? i18n.baseText('mcpServers.events.subscriptions.mode.push')
								: i18n.baseText('mcpServers.events.subscriptions.mode.poll')
						}}
					</N8nBadge>
				</template>
				<template #[`item.since`]="{ item }">
					<N8nTooltip :content="formatDateTime(item.since)">
						<N8nText size="small" :class="$style.wrap">
							<N8nTimeAgo :date="item.since" capitalize live />
						</N8nText>
					</N8nTooltip>
				</template>
				<template #[`item.deliveredCount`]="{ item }">
					<N8nText size="small" data-test-id="mcp-server-event-subscription-delivered">
						{{ item.deliveredCount }}
					</N8nText>
				</template>
			</N8nDataTableServer>
		</section>

		<section :class="$style.section" data-test-id="mcp-server-event-log">
			<header :class="$style.sectionHeader">
				<div :class="$style.sectionTitle">
					<N8nText tag="h2" bold color="text-dark">
						{{ i18n.baseText('mcpServers.events.log.title') }}
					</N8nText>
					<N8nBadge
						v-if="feed.occurrences.value"
						variant="subtle"
						size="small"
						data-test-id="mcp-server-event-log-count"
					>
						{{ total }}
					</N8nBadge>
				</div>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.events.log.description') }}
				</N8nText>
			</header>

			<div :class="$style.controls">
				<div :class="$style.controlsGroup">
					<N8nCheckbox
						v-model="feed.autoRefresh.value"
						:label="i18n.baseText('mcpServers.logs.autoRefresh')"
						data-test-id="mcp-server-event-log-auto-refresh"
					/>
					<N8nButton
						variant="ghost"
						size="small"
						icon="refresh-cw"
						:label="i18n.baseText('mcpServers.logs.refresh')"
						:disabled="feed.loading.value"
						data-test-id="mcp-server-event-log-refresh"
						@click="feed.load()"
					/>
				</div>
				<N8nSelect2
					:model-value="feed.eventName.value"
					:items="eventNameOptions"
					size="small"
					menu-width="content"
					align="end"
					:aria-label="i18n.baseText('mcpServers.events.log.filter.label')"
					:class="$style.filter"
					data-test-id="mcp-server-event-log-filter"
					@update:model-value="onEventName"
				/>
			</div>

			<N8nLoading2 v-if="!feed.occurrences.value && !feed.loadFailed.value" :rows="4" />
			<N8nEmptyState
				v-else-if="!feed.occurrences.value"
				:icon="{ type: 'icon', value: 'triangle-alert' }"
				:heading="i18n.baseText('mcpServers.events.log.loadError')"
				:button-text="i18n.baseText('mcpServers.logs.load.retry')"
				data-test-id="mcp-server-event-log-load-error"
				@click:button="feed.load()"
			/>
			<N8nEmptyState
				v-else-if="total === 0 && filtered"
				:icon="{ type: 'icon', value: 'satellite-dish' }"
				:heading="i18n.baseText('mcpServers.events.log.empty.filtered.heading')"
				:description="
					i18n.baseText('mcpServers.events.log.empty.filtered.description', {
						interpolate: { name: feed.eventName.value },
					})
				"
				:button-text="i18n.baseText('mcpServers.events.log.filter.reset')"
				data-test-id="mcp-server-event-log-empty-filtered"
				@click:button="feed.setEventName(ALL_EVENTS)"
			/>
			<N8nEmptyState
				v-else-if="total === 0"
				:icon="{ type: 'icon', value: 'satellite-dish' }"
				:heading="i18n.baseText('mcpServers.events.log.empty.heading')"
				:description="i18n.baseText('mcpServers.events.log.empty.description')"
				data-test-id="mcp-server-event-log-empty"
			/>
			<template v-else>
				<div :class="$style.log">
					<table :class="$style.table" data-test-id="mcp-server-event-log-table">
						<thead>
							<tr>
								<th :class="$style.timeColumn">
									{{ i18n.baseText('mcpServers.events.log.column.time') }}
								</th>
								<th :class="$style.eventColumn">
									{{ i18n.baseText('mcpServers.events.log.column.event') }}
								</th>
								<th :class="$style.sourceColumn">
									{{ i18n.baseText('mcpServers.events.log.column.source') }}
								</th>
								<th :class="$style.recipientsColumn">
									{{ i18n.baseText('mcpServers.events.log.column.recipients') }}
								</th>
								<th :class="$style.deliveriesColumn">
									{{ i18n.baseText('mcpServers.events.log.column.deliveries') }}
								</th>
								<th>{{ i18n.baseText('mcpServers.events.log.column.data') }}</th>
							</tr>
						</thead>
						<tbody>
							<template v-for="occurrence in occurrences" :key="occurrence.id">
								<tr
									:class="[
										$style.row,
										{
											[$style.fresh]: feed.highlightedIds.value.has(occurrence.id),
											[$style.expanded]: expandedIds.has(occurrence.id),
										},
									]"
									data-test-id="mcp-server-event-log-row"
									:data-new="String(feed.highlightedIds.value.has(occurrence.id))"
									@click="onRowClick($event, occurrence.id)"
								>
									<td>
										<N8nTooltip :content="formatDateTime(occurrence.createdAt)">
											<span :class="$style.time" data-test-id="mcp-server-event-log-time">
												<N8nText size="small">{{ formatTime(occurrence.createdAt) }}</N8nText>
												<N8nText
													v-if="formatDay(occurrence.createdAt)"
													size="xsmall"
													color="text-light"
												>
													{{ formatDay(occurrence.createdAt) }}
												</N8nText>
											</span>
										</N8nTooltip>
									</td>
									<td>
										<!-- Text from the server: the content slot renders it as text, the content prop as HTML. -->
										<N8nTooltip as-child>
											<template #content>{{ occurrence.name }}</template>
											<N8nText
												size="small"
												bold
												color="text-dark"
												:class="[$style.eventName, $style.truncate]"
												data-test-id="mcp-server-event-log-name"
											>
												{{ occurrence.name }}
											</N8nText>
										</N8nTooltip>
									</td>
									<td data-test-id="mcp-server-event-log-source">
										<N8nBadge v-if="occurrence.source === 'test'" variant="warning" size="small">
											{{ i18n.baseText('mcpServers.events.log.source.test') }}
										</N8nBadge>
										<N8nTooltip v-else as-child>
											<template #content>{{ sourceLabel(occurrence) }}</template>
											<span :class="$style.truncate">
												<N8nLink
													v-if="executionHref(occurrence)"
													:to="executionHref(occurrence)!"
													new-window
													size="small"
													:aria-label="
														i18n.baseText('mcpServers.events.log.source.viewExecution', {
															interpolate: { source: sourceLabel(occurrence) },
														})
													"
													data-test-id="mcp-server-event-log-execution"
												>
													{{ sourceLabel(occurrence) }}
													<N8nIcon icon="external-link" size="xsmall" />
												</N8nLink>
												<N8nText v-else size="small">{{ sourceLabel(occurrence) }}</N8nText>
											</span>
										</N8nTooltip>
									</td>
									<td>
										<N8nTooltip :disabled="recipientNames(occurrence).length === 0">
											<template #content>
												<div v-for="name in recipientNames(occurrence)" :key="name">{{ name }}</div>
											</template>
											<N8nText
												size="small"
												:color="occurrence.recipients === null ? 'text-light' : undefined"
												:class="$style.truncate"
												data-test-id="mcp-server-event-log-recipients"
											>
												{{ recipientsLabel(occurrence) }}
											</N8nText>
										</N8nTooltip>
									</td>
									<td>
										<N8nText
											size="small"
											:color="occurrence.deliveryCount === 0 ? 'text-light' : undefined"
											data-test-id="mcp-server-event-log-deliveries"
										>
											{{ occurrence.deliveryCount }}
										</N8nText>
									</td>
									<td>
										<!-- Raw button: N8nButton does not support a truncating code preview with a trailing chevron. -->
										<button
											type="button"
											:class="$style.preview"
											:aria-expanded="expandedIds.has(occurrence.id)"
											:aria-controls="`${baseId}-data-${occurrence.id}`"
											:aria-label="
												i18n.baseText('mcpServers.events.log.toggleData', {
													interpolate: { name: occurrence.name },
												})
											"
											data-test-id="mcp-server-event-log-toggle"
											@click="toggle(occurrence.id)"
										>
											<McpServerEventJson :value="occurrence.data" :class="$style.previewJson" />
											<N8nIcon
												:icon="expandedIds.has(occurrence.id) ? 'chevron-down' : 'chevron-right'"
												:size="14"
												:class="$style.chevron"
											/>
										</button>
									</td>
								</tr>
								<tr
									v-if="expandedIds.has(occurrence.id)"
									:id="`${baseId}-data-${occurrence.id}`"
									:class="$style.detailRow"
									data-test-id="mcp-server-event-log-data"
								>
									<td colspan="6">
										<div :class="$style.detail">
											<div :class="$style.detailHeader">
												<N8nText size="small" color="text-light" :class="$style.eventId">
													{{
														i18n.baseText('mcpServers.events.log.eventId', {
															interpolate: { id: occurrence.eventId },
														})
													}}
												</N8nText>
												<N8nButton
													variant="ghost"
													size="xsmall"
													:icon="isCopied(occurrence.id) ? 'check' : 'copy'"
													:label="
														isCopied(occurrence.id)
															? i18n.baseText('generic.copied')
															: i18n.baseText('generic.copy')
													"
													data-test-id="mcp-server-event-log-copy"
													@click="onCopy(occurrence)"
												/>
											</div>
											<pre
												:class="$style.code"
											><McpServerEventJson :value="occurrence.data" pretty links /></pre>
										</div>
									</td>
								</tr>
							</template>
						</tbody>
					</table>
				</div>
				<div :class="$style.pagination">
					<N8nPagination
						:page="feed.page.value + 1"
						:items-per-page="feed.itemsPerPage.value"
						:total="total"
						:page-sizes="[10, 25, 50, 100]"
						:show-total="false"
						data-test-id="mcp-server-event-log-pagination"
						@update:page="feed.setPage($event - 1, feed.itemsPerPage.value)"
						@update:items-per-page="feed.setPage(0, $event)"
					/>
				</div>
			</template>
		</section>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/motion';

.tab {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xl);
	padding-top: var(--spacing--xs);
	padding-bottom: var(--spacing--2xl);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	min-width: 0;
}

.sectionHeader {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.sectionTitle {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

/* The dot is green and moves while a client is subscribed. */
.pulse {
	position: relative;
	flex-shrink: 0;
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	border-radius: var(--radius--full);
	background-color: var(--border-color--strong);
}

.pulseOn {
	background-color: var(--color--success);

	&::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		background-color: inherit;
		animation: pulse var(--duration--slowest) var(--easing--ease-out) infinite;

		@include motion.reduced-motion;
	}
}

@keyframes pulse {
	from {
		opacity: 0.6;
		transform: scale(1);
	}

	to {
		opacity: 0;
		transform: scale(3);
	}
}

.placeholder {
	display: flex;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--lg) var(--spacing--sm);
	border: var(--border-width) dashed var(--border-color);
	border-radius: var(--radius);
	color: var(--text-color--subtler);
}

.person {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
	padding: var(--spacing--3xs) 0;
}

.personText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
	overflow: hidden;
}

.truncate {
	display: block;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

/* A cell of the table keeps its text on one line. This text can have two lines. */
.wrap {
	display: block;
	padding: var(--spacing--3xs) 0;
	white-space: normal;
	overflow-wrap: anywhere;
}

.eventName {
	font-family: var(--font-family--monospace);
}

.subscriptionEvent {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
	padding: var(--spacing--3xs) 0;
}

.tags {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--4xs);
}

.tag {
	max-width: 100%;
	font-family: var(--font-family--monospace);
}

.controls {
	display: flex;
	align-items: center;
	justify-content: space-between;
	flex-wrap: wrap;
	gap: var(--spacing--xs);
}

.controlsGroup {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.filter {
	width: auto;
}

.log {
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--surface);
	overflow-x: auto;
}

.table {
	width: 100%;
	min-width: calc(var(--spacing--5xl) * 3);
	border-collapse: separate;
	border-spacing: 0;
	table-layout: fixed;
	font-size: var(--font-size--sm);

	th {
		height: var(--height--lg);
		padding: 0 var(--spacing--2xs);
		border-bottom: var(--border);
		background-color: var(--background--subtle);
		color: var(--text-color--subtle);
		font-size: var(--font-size--2xs);
		font-weight: var(--font-weight--medium);
		text-align: start;
		white-space: nowrap;
	}

	td {
		height: var(--height--2xl);
		padding: 0 var(--spacing--2xs);
		overflow: hidden;
	}

	th:first-child,
	td:first-child {
		padding-inline-start: var(--spacing--sm);
	}

	th:last-child,
	td:last-child {
		padding-inline-end: var(--spacing--sm);
	}

	tbody tr + tr > td {
		border-top: var(--border);
	}

	/* The payload belongs to the row above it, so no line divides them. */
	tbody tr.detailRow > td {
		height: auto;
		padding: 0;
		border-top: none;
	}
}

/*
 * Time, Recipients, and Deliveries are narrow. Event and Source have a medium width and an
 * ellipsis. The Data column has no width, so it takes all the space that the other columns leave.
 */
.timeColumn {
	width: calc(var(--spacing--3xl) + var(--spacing--lg));
}

.eventColumn {
	width: calc(var(--spacing--4xl) + var(--spacing--md));
}

.sourceColumn {
	width: var(--spacing--4xl);
}

.recipientsColumn {
	width: calc(var(--spacing--3xl) + var(--spacing--lg));
}

.deliveriesColumn {
	width: calc(var(--spacing--3xl) + var(--spacing--xs));
}

.row {
	cursor: pointer;

	&:hover {
		background-color: var(--background--hover);
	}
}

.expanded {
	background-color: var(--background--subtle);
}

/*
 * A row that the latest refresh brought. The color and the bar at the start of the row fade, so
 * the row is noticeable for a moment.
 */
.fresh {
	animation: fresh-row calc(var(--duration--slowest) * 2) var(--easing--ease-in-out);

	@include motion.reduced-motion;

	> td:first-child {
		animation: fresh-bar calc(var(--duration--slowest) * 2) var(--easing--ease-in-out);

		@include motion.reduced-motion;
	}
}

@keyframes fresh-row {
	from,
	50% {
		background-color: var(--background--success);
	}
}

@keyframes fresh-bar {
	from,
	50% {
		box-shadow: inset var(--spacing--5xs) 0 0 var(--color--success);
	}

	to {
		box-shadow: inset var(--spacing--5xs) 0 0 transparent;
	}
}

.time {
	display: flex;
	flex-direction: column;
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

.preview {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	width: 100%;
	min-width: 0;
	padding: var(--spacing--4xs) 0;
	border: none;
	border-radius: var(--radius--3xs);
	background: none;
	text-align: start;
	cursor: pointer;

	&:focus-visible {
		@include focus.focus-ring;
	}
}

.previewJson {
	flex: 1;
	min-width: 0;
}

.chevron {
	flex-shrink: 0;
	color: var(--text-color--subtler);
}

.detailRow {
	background-color: var(--background--subtle);
}

.detail {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs) var(--spacing--sm) var(--spacing--sm);
}

.detailHeader {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.eventId {
	min-width: 0;
	font-family: var(--font-family--monospace);
	overflow-wrap: anywhere;
}

.code {
	margin: 0;
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--surface);
	max-height: calc(var(--spacing--5xl) * 2);
	overflow: auto;
}

.pagination {
	display: flex;
	justify-content: flex-end;
}
</style>
