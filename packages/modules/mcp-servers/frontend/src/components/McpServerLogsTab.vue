<script setup lang="ts">
import type {
	McpServerEventLogEntry,
	McpServerPerson,
	McpServerResponse,
	McpServerToolCallResponse,
	McpServerToolCallSortBy,
	McpServerToolCallSortDirection,
	McpServerToolCallStatus,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import {
	N8nAvatar,
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nEmptyState,
	N8nIcon,
	N8nLink,
	N8nLoading2,
	N8nSelect2,
	N8nTableBase,
	N8nTabs,
	N8nText,
	N8nTimeAgo,
	N8nTooltip,
} from '@n8n/design-system';
import { N8nDataTableServer, type TableHeader, type TableOptions } from '@n8n/design-system/legacy';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { useMcpServerToolCalls } from '../composables/useMcpServerToolCalls';
import { listMcpServerEventOccurrences } from '../mcp-servers.api';
import McpServerLogsFilter from './McpServerLogsFilter.vue';

const props = defineProps<{
	server: McpServerResponse;
}>();

const i18n = useI18n();
const router = useRouter();

const logs = useMcpServerToolCalls(
	() => props.server.projectId,
	() => props.server.id,
);

const rootStore = useRootStore();
const logType = ref('tools');
const showEvents = computed(() => logType.value === 'events');
const logTypes = computed(() => [
	{ value: 'tools', label: i18n.baseText('mcpServers.logs.toolCalls') },
	{ value: 'events', label: i18n.baseText('mcpServers.events.title') },
]);
const eventRows = ref<McpServerEventLogEntry[]>([]);
const loadingEvents = ref(false);
const eventLoadFailed = ref(false);
const latestEventFetch = useLatestFetch();

async function loadEvents() {
	const isLatest = latestEventFetch.next();
	loadingEvents.value = true;
	eventLoadFailed.value = false;
	try {
		const entries = await listMcpServerEventOccurrences(
			rootStore.restApiContext,
			props.server.projectId,
			props.server.id,
		);
		if (isLatest()) eventRows.value = entries;
	} catch {
		if (isLatest()) eventLoadFailed.value = true;
	} finally {
		if (isLatest()) loadingEvents.value = false;
	}
}

watch([showEvents, () => props.server.id], () => {
	if (!showEvents.value) return;
	logs.autoRefresh.value = false;
	eventRows.value = [];
	void loadEvents();
});

function reload() {
	return showEvents.value ? loadEvents() : logs.load();
}

type SortOptionKey =
	| 'startedAt:desc'
	| 'startedAt:asc'
	| 'durationMs:desc'
	| 'durationMs:asc'
	| 'toolName:asc'
	| 'toolName:desc'
	| 'status:asc'
	| 'status:desc';

const SORT_OPTION_MAP: Record<
	SortOptionKey,
	{ field: McpServerToolCallSortBy; direction: McpServerToolCallSortDirection }
> = {
	'startedAt:desc': { field: 'startedAt', direction: 'desc' },
	'startedAt:asc': { field: 'startedAt', direction: 'asc' },
	'durationMs:desc': { field: 'durationMs', direction: 'desc' },
	'durationMs:asc': { field: 'durationMs', direction: 'asc' },
	'toolName:asc': { field: 'toolName', direction: 'asc' },
	'toolName:desc': { field: 'toolName', direction: 'desc' },
	'status:asc': { field: 'status', direction: 'asc' },
	'status:desc': { field: 'status', direction: 'desc' },
};

const sortOptions = computed(() => [
	{ value: 'startedAt:desc', label: i18n.baseText('mcpServers.logs.sort.newest') },
	{ value: 'startedAt:asc', label: i18n.baseText('mcpServers.logs.sort.oldest') },
	{ value: 'durationMs:desc', label: i18n.baseText('mcpServers.logs.sort.longest') },
	{ value: 'durationMs:asc', label: i18n.baseText('mcpServers.logs.sort.shortest') },
	{ value: 'toolName:asc', label: i18n.baseText('mcpServers.logs.sort.toolAsc') },
	{ value: 'toolName:desc', label: i18n.baseText('mcpServers.logs.sort.toolDesc') },
	{ value: 'status:asc', label: i18n.baseText('mcpServers.logs.sort.statusAsc') },
	{ value: 'status:desc', label: i18n.baseText('mcpServers.logs.sort.statusDesc') },
]);

const selectedSortKey = computed<SortOptionKey>(
	() => `${logs.sortBy.value}:${logs.sortDirection.value}`,
);

const tableSortBy = computed(() => [
	{ id: logs.sortBy.value, desc: logs.sortDirection.value === 'desc' },
]);

const STATUS_BADGES: Record<
	McpServerToolCallStatus,
	{ variant: 'success' | 'danger' | 'warning'; label: BaseTextKey }
> = {
	success: { variant: 'success', label: 'mcpServers.logs.status.success' },
	error: { variant: 'danger', label: 'mcpServers.logs.status.error' },
	unfinished: { variant: 'warning', label: 'mcpServers.logs.status.unfinished' },
};

const rows = computed(() => logs.data.value?.items ?? []);
const total = computed(() => logs.data.value?.total ?? 0);
const filterTools = computed(() => logs.data.value?.filters.tools ?? []);
const filterCallers = computed(() => logs.data.value?.filters.callers ?? []);

const headers = computed<Array<TableHeader<McpServerToolCallResponse>>>(() => [
	{
		title: i18n.baseText('mcpServers.logs.column.tool'),
		key: 'toolName',
		width: 130,
	},
	{
		title: i18n.baseText('mcpServers.logs.column.person'),
		key: 'caller',
		disableSort: true,
		width: 150,
	},
	{
		title: i18n.baseText('mcpServers.logs.column.client'),
		key: 'clientName',
		disableSort: true,
		width: 100,
	},
	{
		title: i18n.baseText('mcpServers.logs.column.status'),
		key: 'status',
		width: 108,
	},
	{
		title: i18n.baseText('mcpServers.logs.column.startedAt'),
		key: 'startedAt',
		width: 102,
	},
	{
		title: i18n.baseText('mcpServers.logs.column.duration'),
		key: 'durationMs',
		width: 80,
	},
	{
		title: i18n.baseText('mcpServers.logs.column.execution'),
		key: 'executionId',
		disableSort: true,
		width: 120,
	},
]);

const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
	dateStyle: 'medium',
	timeStyle: 'medium',
});

function formatTimestamp(iso: string): string {
	const parsed = new Date(iso);
	return Number.isNaN(parsed.getTime()) ? iso : dateTimeFormat.format(parsed);
}

function formatDuration(durationMs: number): string {
	return i18n.displayTimer(durationMs, true);
}

function displayName(person: McpServerPerson | null): string {
	if (!person) return i18n.baseText('mcpServers.connections.unknownPerson');
	const name = [person.firstName, person.lastName].filter(Boolean).join(' ');
	return name || person.email || i18n.baseText('mcpServers.connections.unknownPerson');
}

function executionHref(item: McpServerToolCallResponse | McpServerEventLogEntry): string | null {
	const workflowId =
		'workflowId' in item ? item.workflowId : item.toolKind === 'workflow' && item.targetId;
	if (!workflowId || !item.executionId) return null;
	return router.resolve({
		name: VIEWS.EXECUTION_PREVIEW,
		params: { workflowId, executionId: item.executionId },
	}).href;
}

function onSortSelect(value: string | number | undefined) {
	if (typeof value !== 'string' || !(value in SORT_OPTION_MAP)) return;
	const { field, direction } = SORT_OPTION_MAP[value as SortOptionKey];
	logs.setSort(field, direction);
}

function isSortableField(id: string): id is McpServerToolCallSortBy {
	return id === 'startedAt' || id === 'durationMs' || id === 'toolName' || id === 'status';
}

function onTableOptionsUpdate(options: TableOptions) {
	if (options.page !== logs.page.value || options.itemsPerPage !== logs.itemsPerPage.value) {
		logs.setPage(options.page, options.itemsPerPage);
		return;
	}
	const nextSort = options.sortBy[0];
	if (!nextSort) {
		// TanStack Table clears sort after `desc`; flip direction instead since the API always sorts.
		logs.setSort(logs.sortBy.value, logs.sortDirection.value === 'desc' ? 'asc' : 'desc');
		return;
	}
	if (isSortableField(nextSort.id)) {
		const nextDirection: McpServerToolCallSortDirection = nextSort.desc ? 'desc' : 'asc';
		if (nextSort.id !== logs.sortBy.value || nextDirection !== logs.sortDirection.value) {
			logs.setSort(nextSort.id, nextDirection);
		}
	}
}

defineExpose({ reload });
</script>

<template>
	<div :class="$style.tab" data-test-id="mcp-server-logs">
		<div :class="$style.controls">
			<div :class="$style.controlsLeft">
				<N8nTabs
					v-model="logType"
					variant="filled"
					size="small"
					:options="logTypes"
					:class="$style.logTypeTabs"
				/>
				<N8nCheckbox
					v-if="!showEvents"
					v-model="logs.autoRefresh.value"
					:label="i18n.baseText('mcpServers.logs.autoRefresh')"
					data-test-id="mcp-server-logs-auto-refresh"
				/>
				<N8nButton
					variant="ghost"
					size="small"
					icon="refresh-cw"
					:label="i18n.baseText('mcpServers.logs.refresh')"
					:disabled="showEvents ? loadingEvents : logs.loading.value"
					data-test-id="mcp-server-logs-refresh"
					@click="reload"
				/>
			</div>
			<div v-if="!showEvents" :class="$style.controlsRight">
				<N8nSelect2
					:model-value="selectedSortKey"
					:items="sortOptions"
					size="small"
					menu-width="content"
					align="end"
					:aria-label="i18n.baseText('mcpServers.logs.sort.label')"
					:class="$style.sortSelect"
					data-test-id="mcp-server-logs-sort"
					@update:model-value="onSortSelect"
				/>
				<McpServerLogsFilter
					:model-value="logs.filters.value"
					:active-count="logs.activeFilterCount.value"
					:tools="filterTools"
					:callers="filterCallers"
					@update:model-value="logs.setFilters"
					@reset="logs.resetFilters"
				/>
			</div>
		</div>

		<template v-if="showEvents">
			<N8nText v-if="eventRows.length && !eventLoadFailed" tag="p" size="small" color="text-light">
				{{ i18n.baseText('mcpServers.logs.events.hint') }}
			</N8nText>
			<N8nLoading2 v-if="loadingEvents && !eventRows.length" :rows="4" />
			<N8nEmptyState
				v-else-if="eventLoadFailed"
				:icon="{ type: 'icon', value: 'triangle-alert' }"
				:heading="i18n.baseText('mcpServers.logs.events.error')"
			/>
			<N8nEmptyState
				v-else-if="!eventRows.length"
				:icon="{ type: 'icon', value: 'bell' }"
				:heading="i18n.baseText('mcpServers.logs.events.empty')"
				:description="i18n.baseText('mcpServers.logs.events.empty.description')"
			/>
			<N8nTableBase v-else>
				<thead>
					<tr>
						<th>{{ i18n.baseText('mcpServers.logs.column.event') }}</th>
						<th>{{ i18n.baseText('mcpServers.logs.column.sent') }}</th>
						<th>{{ i18n.baseText('mcpServers.logs.column.execution') }}</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="entry in eventRows" :key="entry.eventId">
						<td>{{ entry.name }}</td>
						<td>
							<time :datetime="entry.createdAt">{{ formatTimestamp(entry.createdAt) }}</time>
						</td>
						<td>
							<N8nLink
								v-if="executionHref(entry)"
								:to="executionHref(entry)!"
								new-window
								size="small"
								:class="$style.executionLink"
							>
								{{ i18n.baseText('mcpServers.logs.viewExecution') }}
								<N8nIcon icon="external-link" size="xsmall" />
							</N8nLink>
							<N8nText v-else size="small" color="text-light">–</N8nText>
						</td>
					</tr>
				</tbody>
			</N8nTableBase>
		</template>
		<N8nLoading2 v-else-if="!logs.data.value && logs.loading.value" :rows="4" />
		<N8nEmptyState
			v-else-if="!logs.data.value && logs.loadFailed.value"
			:icon="{ type: 'icon', value: 'triangle-alert' }"
			:heading="i18n.baseText('mcpServers.logs.load.error')"
			:button-text="i18n.baseText('mcpServers.logs.load.retry')"
			data-test-id="mcp-server-logs-load-error"
			@click:button="logs.load()"
		/>
		<N8nEmptyState
			v-else-if="logs.data.value && total === 0 && logs.activeFilterCount.value === 0"
			:icon="{ type: 'icon', value: 'scroll-text' }"
			:heading="i18n.baseText('mcpServers.logs.empty.heading')"
			:description="i18n.baseText('mcpServers.logs.empty.description')"
			data-test-id="mcp-server-logs-empty"
		/>
		<N8nEmptyState
			v-else-if="logs.data.value && total === 0"
			:icon="{ type: 'icon', value: 'scroll-text' }"
			:heading="i18n.baseText('mcpServers.logs.empty.filtered.heading')"
			:description="i18n.baseText('mcpServers.logs.empty.filtered.description')"
			:button-text="i18n.baseText('mcpServers.logs.filter.reset')"
			data-test-id="mcp-server-logs-empty-filtered"
			@click:button="logs.resetFilters()"
		/>
		<N8nDataTableServer
			v-else-if="logs.data.value"
			:headers="headers"
			:items="rows"
			:items-length="total"
			:loading="logs.loading.value"
			:page="logs.page.value"
			:items-per-page="logs.itemsPerPage.value"
			:sort-by="tableSortBy"
			item-value="id"
			data-test-id="mcp-server-logs-table"
			@update:options="onTableOptionsUpdate"
		>
			<template #[`item.toolName`]="{ item }">
				<N8nTooltip as-child :content="item.toolName">
					<N8nText size="small" :class="$style.toolName" data-test-id="mcp-server-log-tool">
						{{ item.toolName }}
					</N8nText>
				</N8nTooltip>
			</template>
			<template #[`item.caller`]="{ item }">
				<div :class="$style.person" data-test-id="mcp-server-log-person">
					<N8nAvatar
						:first-name="item.caller?.firstName ?? undefined"
						:last-name="item.caller?.lastName ?? undefined"
						size="small"
					/>
					<div :class="$style.personText">
						<N8nText bold size="small" :class="$style.truncate">{{
							displayName(item.caller)
						}}</N8nText>
						<N8nText
							v-if="item.caller?.email && item.caller.email !== displayName(item.caller)"
							size="small"
							color="text-light"
							:class="$style.truncate"
						>
							{{ item.caller.email }}
						</N8nText>
					</div>
				</div>
			</template>
			<template #[`item.clientName`]="{ item }">
				<N8nText size="small" data-test-id="mcp-server-log-client">
					{{ item.clientName }}
				</N8nText>
			</template>
			<template #[`item.status`]="{ item }">
				<N8nTooltip v-if="item.errorMessage" :content-class="$style.errorTooltip">
					<template #content>
						<!-- Caller text: the content slot renders it as text, the content prop as HTML. -->
						<span :class="$style.errorText" data-test-id="mcp-server-log-error-message">{{
							item.errorMessage
						}}</span>
					</template>
					<N8nBadge
						:variant="STATUS_BADGES[item.status].variant"
						size="small"
						data-test-id="mcp-server-log-status"
					>
						{{ i18n.baseText(STATUS_BADGES[item.status].label) }}
					</N8nBadge>
				</N8nTooltip>
				<N8nBadge
					v-else
					:variant="STATUS_BADGES[item.status].variant"
					size="small"
					data-test-id="mcp-server-log-status"
				>
					{{ i18n.baseText(STATUS_BADGES[item.status].label) }}
				</N8nBadge>
			</template>
			<template #[`item.startedAt`]="{ item }">
				<N8nTooltip :content="formatTimestamp(item.startedAt)">
					<N8nText size="small" data-test-id="mcp-server-log-started">
						<N8nTimeAgo :date="item.startedAt" capitalize />
					</N8nText>
				</N8nTooltip>
			</template>
			<template #[`item.durationMs`]="{ item }">
				<N8nText size="small" data-test-id="mcp-server-log-duration">
					{{ formatDuration(item.durationMs) }}
				</N8nText>
			</template>
			<template #[`item.executionId`]="{ item }">
				<N8nLink
					v-if="executionHref(item)"
					:to="executionHref(item)!"
					new-window
					size="small"
					:class="$style.executionLink"
					data-test-id="mcp-server-log-view-execution"
					data-attr="mcp-server-log-view-execution"
				>
					{{ i18n.baseText('mcpServers.logs.viewExecution') }}
					<N8nIcon icon="external-link" size="xsmall" />
				</N8nLink>
				<N8nText v-else size="small" color="text-light">–</N8nText>
			</template>
		</N8nDataTableServer>
	</div>
</template>

<style lang="scss" module>
.tab {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	padding-top: var(--spacing--xs);
}

.controls {
	display: flex;
	align-items: center;
	justify-content: space-between;
	flex-wrap: wrap;
	gap: var(--spacing--xs);
}

.controlsLeft,
.controlsRight {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.controlsLeft {
	flex-wrap: wrap;
}

.logTypeTabs,
.sortSelect {
	width: auto;
}

.toolName {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.truncate {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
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

/* Error texts can have 2,000 characters: start at the top and scroll inside the tooltip. */
.errorTooltip:global(.n8n-tooltip) {
	max-width: 320px;
	max-height: min(var(--reka-tooltip-content-available-height), 50vh);
	overflow-y: auto;
	justify-content: flex-start;
	align-items: flex-start;
}

.errorText {
	white-space: pre-wrap;
}

.executionLink {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}
</style>
