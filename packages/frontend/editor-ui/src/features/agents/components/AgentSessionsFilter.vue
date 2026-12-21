<script setup lang="ts">
import { n8nChatOriginLabelKey } from '../composables/useAgentsN8nChatVariantC';
import {
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nPopover,
	N8nSelect2 as N8nSelect,
	N8nTagsInput2 as N8nTagsInput,
	type TagsInputValue,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ElDatePicker } from 'element-plus';
import { computed } from 'vue';
import type { SelectItem, SelectValue } from '@n8n/design-system/v2/components/Select/Select.types';

import {
	defaultAgentSessionFilters,
	type AgentSessionFilters,
} from '../composables/useAgentThreadsApi';

const DATE_TIME_MASK = 'YYYY-MM-DD HH:mm';

const props = defineProps<{
	modelValue: AgentSessionFilters;
	/** Shows the gold case filter. The list applies it, not the sessions request. */
	showGoldFilter?: boolean;
	goldOnly?: boolean;
}>();

const emit = defineEmits<{
	/** `goldOnly` comes with the filters when one action changes both, so the list applies them once. */
	filterChanged: [value: AgentSessionFilters, options?: { goldOnly?: boolean }];
	'update:goldOnly': [value: boolean];
}>();

const i18n = useI18n();

const statuses: Array<{ id: AgentSessionFilters['status']; name: string }> = [
	{ id: 'all', name: i18n.baseText('agentSessions.filters.anyStatus') },
	{ id: 'running', name: i18n.baseText('agentSessions.status.running') },
	{ id: 'succeeded', name: i18n.baseText('agentSessions.status.succeeded') },
	{ id: 'error', name: i18n.baseText('agentSessions.status.error') },
	{ id: 'cancelled', name: i18n.baseText('agentSessions.status.cancelled') },
	{ id: 'interrupted', name: i18n.baseText('agentSessions.status.interrupted') },
	{ id: 'awaiting', name: i18n.baseText('agentSessions.status.awaiting') },
];

const origins = computed<Array<{ id: AgentSessionFilters['origin']; name: string }>>(() => [
	{ id: 'all', name: i18n.baseText('agentSessions.filters.anyOrigin') },
	{ id: 'preview', name: i18n.baseText('agentSessions.origin.preview') },
	{ id: 'instance-ai', name: i18n.baseText('agentSessions.origin.instanceAi') },
	{ id: 'mcp', name: i18n.baseText('agentSessions.origin.mcp') },
	{ id: 'sub-agent', name: i18n.baseText('agentSessions.origin.subAgent') },
	{ id: 'schedule', name: i18n.baseText('agentSessions.origin.schedule') },
	{ id: 'workflow', name: i18n.baseText('agentSessions.origin.workflow') },
	{ id: 'n8n_chat_production', name: i18n.baseText(n8nChatOriginLabelKey()) },
	{ id: 'slack', name: i18n.baseText('agentSessions.origin.slack') },
	{ id: 'telegram', name: i18n.baseText('agentSessions.origin.telegram') },
	{ id: 'linear', name: i18n.baseText('agentSessions.origin.linear') },
	{ id: 'discord', name: i18n.baseText('agentSessions.origin.discord') },
	{ id: 'whatsapp', name: i18n.baseText('agentSessions.origin.whatsapp') },
	{ id: 'teams', name: i18n.baseText('agentSessions.origin.teams') },
	{ id: 'webhook', name: i18n.baseText('agentSessions.origin.webhook') },
	{ id: 'public_api', name: i18n.baseText('agentSessions.origin.publicApi') },
	{ id: 'mcp_server', name: i18n.baseText('agentSessions.origin.mcpServer') },
]);

const statusItems: SelectItem[] = statuses.map(({ id, name }) => ({ value: id, label: name }));
const originItems = computed<SelectItem[]>(() =>
	origins.value.map(({ id, name }) => ({ value: id, label: name })),
);

function onStatusChange(value: SelectValue | undefined) {
	const status = statuses.find((item) => item.id === value)?.id;
	if (status) updateFilter({ status });
}

function onOriginChange(value: SelectValue | undefined) {
	const origin = origins.value.find((item) => item.id === value)?.id;
	if (origin) updateFilter({ origin });
}

const activeFilterCount = computed(
	() =>
		[
			props.modelValue.status !== 'all',
			props.modelValue.origin !== 'all',
			Boolean(props.modelValue.startDate),
			Boolean(props.modelValue.endDate),
			props.modelValue.sessionIds !== undefined,
			props.showGoldFilter && props.goldOnly,
		].filter(Boolean).length,
);

/** The dot shows only by color, so the accessible name carries the active filter count. */
const filterButtonLabel = computed(() =>
	activeFilterCount.value > 0
		? i18n.baseText('agentSessions.filters.buttonLabelActive', {
				interpolate: { count: String(activeFilterCount.value) },
			})
		: i18n.baseText('forms.resourceFiltersDropdown.filters'),
);

/** Removing the last ID clears the filter. An empty list would match no sessions. */
function onSessionIdsChange(values: TagsInputValue[]) {
	const sessionIds = [
		...new Set(values.filter((value) => typeof value === 'string').map((value) => value.trim())),
	].filter(Boolean);
	updateFilter({ sessionIds: sessionIds.length > 0 ? sessionIds : undefined });
}

function updateFilter(value: Partial<AgentSessionFilters>) {
	emit('filterChanged', { ...props.modelValue, ...value });
}

function reset() {
	// One event clears the gold case filter and the other filters, so the list loads once.
	if (props.goldOnly) {
		emit('filterChanged', defaultAgentSessionFilters(), { goldOnly: false });
		return;
	}
	emit('filterChanged', defaultAgentSessionFilters());
}
</script>

<template>
	<N8nPopover
		side="bottom"
		align="end"
		position-strategy="absolute"
		width="calc(var(--spacing--5xl) + var(--spacing--2xl))"
	>
		<template #trigger>
			<N8nButton
				variant="outline"
				icon-only
				icon="funnel"
				size="medium"
				:aria-label="filterButtonLabel"
				:active="activeFilterCount > 0"
				data-test-id="agent-sessions-filter-button"
				:class="$style.filterButton"
			>
				<template v-if="activeFilterCount > 0" #default>
					<N8nBadge
						:class="$style.filterBadge"
						variant="primary"
						aria-hidden="true"
						data-test-id="agent-sessions-filter-count"
					>
						{{ activeFilterCount }}
					</N8nBadge>
				</template>
			</N8nButton>
		</template>

		<template #content>
			<div :class="$style.form" data-test-id="agent-sessions-filter-form">
				<div :class="$style.group">
					<label for="agent-sessions-filter-status">{{
						i18n.baseText('agentSessions.filters.status')
					}}</label>
					<N8nSelect
						id="agent-sessions-filter-status"
						:model-value="props.modelValue.status"
						data-test-id="agent-sessions-filter-status"
						:items="statusItems"
						size="large"
						@update:model-value="onStatusChange"
					/>
				</div>

				<div :class="$style.group">
					<label for="agent-sessions-filter-origin">{{
						i18n.baseText('agentSessions.filters.origin')
					}}</label>
					<N8nSelect
						id="agent-sessions-filter-origin"
						:model-value="props.modelValue.origin"
						data-test-id="agent-sessions-filter-origin"
						:items="originItems"
						size="large"
						@update:model-value="onOriginChange"
					/>
				</div>

				<div v-if="props.showGoldFilter" :class="$style.checkboxGroup">
					<N8nCheckbox
						:model-value="props.goldOnly"
						:label="i18n.baseText('agentSessions.filters.goldOnly')"
						data-test-id="agent-sessions-filter-gold-only"
						@update:model-value="emit('update:goldOnly', $event === true)"
					/>
				</div>

				<div :class="$style.group">
					<label for="agent-sessions-filter-session-ids">{{
						i18n.baseText('agentSessions.filters.sessionIds')
					}}</label>
					<N8nTagsInput
						id="agent-sessions-filter-session-ids"
						:model-value="props.modelValue.sessionIds ?? []"
						:placeholder="i18n.baseText('agentSessions.filters.sessionIdsPlaceholder')"
						:class="$style.sessionIdFilter"
						add-on-paste
						add-on-blur
						data-test-id="agent-sessions-filter-session-ids"
						@update:model-value="onSessionIdsChange"
					/>
				</div>

				<div :class="$style.group">
					<label for="agent-sessions-filter-start-date">{{
						i18n.baseText('agentSessions.filters.lastActivity')
					}}</label>
					<div :class="$style.dates">
						<ElDatePicker
							id="agent-sessions-filter-start-date"
							:model-value="props.modelValue.startDate"
							type="datetime"
							:format="DATE_TIME_MASK"
							:placeholder="i18n.baseText('agentSessions.filters.earliest')"
							data-test-id="agent-sessions-filter-start-date"
							@change="updateFilter({ startDate: $event ?? '' })"
						/>
						<span :class="$style.divider">{{ i18n.baseText('agentSessions.filters.to') }}</span>
						<ElDatePicker
							id="agent-sessions-filter-end-date"
							:model-value="props.modelValue.endDate"
							type="datetime"
							:format="DATE_TIME_MASK"
							:placeholder="i18n.baseText('agentSessions.filters.latest')"
							data-test-id="agent-sessions-filter-end-date"
							@change="updateFilter({ endDate: $event ?? '' })"
						/>
					</div>
				</div>
			</div>
			<div v-if="activeFilterCount > 0" :class="$style.resetContainer">
				<N8nButton
					variant="outline"
					:class="$style.resetButton"
					data-test-id="agent-sessions-filter-reset"
					@click="reset"
				>
					{{ i18n.baseText('agentSessions.filters.reset') }}
				</N8nButton>
			</div>
		</template>
	</N8nPopover>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/mixins' as mixins;

.group {
	label {
		display: inline-block;
		margin: var(--spacing--sm) 0 var(--spacing--3xs);
		color: var(--color--text--shade-1);
		font-size: var(--font-size--2xs);
	}
}

.checkboxGroup {
	margin-top: var(--spacing--sm);
}

.dates {
	display: flex;
	align-items: center;
	border: var(--border);
	border-radius: var(--radius);
	white-space: nowrap;
}

.divider {
	padding: 0 var(--spacing--md);
	line-height: 100%;
}

.resetContainer {
	padding: var(--spacing--xs) var(--spacing--md);
	border-top: 1px solid var(--border-color--subtle);
}

.resetButton {
	width: 100%;
}

.filterButton {
	position: relative;
}

.filterBadge {
	position: absolute;
	inset-block-start: 0;
	inset-inline-end: 0;
	transform: translate(50%, -50%);
	font-variant-numeric: tabular-nums;
	pointer-events: none;

	// `translate` has no logical form, so mirror it for right-to-left text.
	[dir='rtl'] & {
		transform: translate(-50%, -50%);
	}
}

// The popover scroll area clips its content, so keep the padding inside it. This leaves room
// for the focus rings of the full-width controls.
.form {
	padding-inline: var(--spacing--sm);
	padding-block-end: var(--spacing--sm);
}

.sessionIdFilter {
	max-height: var(--spacing--4xl);
	overflow-y: auto;
	overscroll-behavior: contain;
	@include mixins.scroll-bar;
}
</style>

<style scoped lang="scss">
:deep(.el-date-editor) {
	input {
		height: var(--height--md);
		padding-right: 0;
		border: 0;
	}

	&:last-of-type {
		input {
			padding-left: 0;
		}

		.el-input__prefix {
			display: none;
		}
	}
}
</style>
