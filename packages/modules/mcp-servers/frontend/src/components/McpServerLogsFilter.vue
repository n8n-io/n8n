<script setup lang="ts">
import {
	mcpServerToolCallStatusSchema,
	type McpServerPerson,
	type McpServerToolCallsResponse,
	type McpServerToolCallStatus,
} from '@n8n/api-types';
import {
	N8nBadge,
	N8nButton,
	N8nInputLabel,
	N8nPopover,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, useId } from 'vue';

import type { McpServerToolCallFilterState } from '../composables/useMcpServerToolCalls';

const props = withDefaults(
	defineProps<{
		modelValue: McpServerToolCallFilterState;
		activeCount: number;
		tools: string[];
		callers: McpServerPerson[];
		/** The connectors of the server. Without any, the filter has no Connector field. */
		connectors?: McpServerToolCallsResponse['filters']['connectors'];
	}>(),
	{ connectors: () => [] },
);

const emit = defineEmits<{
	'update:modelValue': [value: McpServerToolCallFilterState];
	reset: [];
}>();

const i18n = useI18n();

const toolSelectId = useId();
const connectorSelectId = useId();
const personSelectId = useId();
const statusSelectId = useId();
const startDateId = useId();
const endDateId = useId();

const hasFilters = computed(() => props.activeCount > 0);

function callerLabel(person: McpServerPerson): string {
	const name = [person.firstName, person.lastName].filter(Boolean).join(' ');
	if (name && person.email && person.email !== name) return `${name} (${person.email})`;
	return name || person.email || i18n.baseText('mcpServers.connections.unknownPerson');
}

const toolOptions = computed(() => [
	{ value: 'all', label: i18n.baseText('mcpServers.logs.filter.allTools') },
	...props.tools.map((name) => ({ value: name, label: name })),
]);

const connectorOptions = computed(() => [
	{ value: 'all', label: i18n.baseText('mcpServers.logs.filter.allConnectors') },
	...props.connectors.map(({ id, name, title }) => ({
		value: id,
		label: title ? `${title} (${name})` : name,
	})),
]);

const personOptions = computed(() => [
	{ value: 'all', label: i18n.baseText('mcpServers.logs.filter.allPeople') },
	...props.callers.map((person) => ({ value: person.userId, label: callerLabel(person) })),
]);

const statusOptions = computed(() => [
	{ value: 'all', label: i18n.baseText('mcpServers.logs.filter.anyStatus') },
	{ value: 'success', label: i18n.baseText('mcpServers.logs.status.success') },
	{ value: 'error', label: i18n.baseText('mcpServers.logs.status.error') },
	{ value: 'unfinished', label: i18n.baseText('mcpServers.logs.status.unfinished') },
]);

function updateField<K extends keyof McpServerToolCallFilterState>(
	key: K,
	value: McpServerToolCallFilterState[K],
) {
	emit('update:modelValue', { ...props.modelValue, [key]: value });
}

function onToolChange(value: string | number | undefined) {
	if (typeof value === 'string') updateField('toolName', value);
}

function onConnectorChange(value: string | number | undefined) {
	if (typeof value === 'string') updateField('connectorId', value);
}

function onPersonChange(value: string | number | undefined) {
	if (typeof value === 'string') updateField('userId', value);
}

function isStatusOption(value: unknown): value is 'all' | McpServerToolCallStatus {
	return value === 'all' || mcpServerToolCallStatusSchema.safeParse(value).success;
}

function onStatusChange(value: string | number | undefined) {
	if (isStatusOption(value)) updateField('status', value);
}

function onDateInput(key: 'startDate' | 'endDate', event: Event) {
	if (event.target instanceof HTMLInputElement) {
		updateField(key, event.target.value);
	}
}
</script>

<template>
	<N8nPopover width="360px" align="end" side="bottom" :content-class="$style.popoverContent">
		<template #trigger>
			<N8nButton
				variant="outline"
				size="small"
				icon="funnel"
				:active="hasFilters"
				:aria-label="i18n.baseText('mcpServers.logs.filter.button')"
				data-test-id="mcp-server-logs-filter-trigger"
			>
				<span>{{ i18n.baseText('mcpServers.logs.filter.button') }}</span>
				<N8nBadge
					v-if="hasFilters"
					variant="primary"
					size="xsmall"
					data-test-id="mcp-server-logs-filter-badge"
				>
					{{ activeCount }}
				</N8nBadge>
			</N8nButton>
		</template>
		<template #content>
			<div :class="$style.form" data-test-id="mcp-server-logs-filter-form">
				<div :class="$style.group">
					<N8nInputLabel
						:label="i18n.baseText('mcpServers.logs.filter.tool')"
						:input-name="toolSelectId"
						:bold="false"
						size="small"
						color="text-base"
					/>
					<N8nSelect2
						:id="toolSelectId"
						:model-value="modelValue.toolName"
						:items="toolOptions"
						size="small"
						data-test-id="mcp-server-logs-filter-tool"
						@update:model-value="onToolChange"
					/>
				</div>

				<div v-if="connectors.length > 0" :class="$style.group">
					<N8nInputLabel
						:label="i18n.baseText('mcpServers.logs.filter.connector')"
						:input-name="connectorSelectId"
						:bold="false"
						size="small"
						color="text-base"
					/>
					<N8nSelect2
						:id="connectorSelectId"
						:model-value="modelValue.connectorId"
						:items="connectorOptions"
						size="small"
						data-test-id="mcp-server-logs-filter-connector"
						@update:model-value="onConnectorChange"
					/>
				</div>

				<div :class="$style.group">
					<N8nInputLabel
						:label="i18n.baseText('mcpServers.logs.filter.person')"
						:input-name="personSelectId"
						:bold="false"
						size="small"
						color="text-base"
					/>
					<N8nSelect2
						:id="personSelectId"
						:model-value="modelValue.userId"
						:items="personOptions"
						size="small"
						data-test-id="mcp-server-logs-filter-person"
						@update:model-value="onPersonChange"
					/>
				</div>

				<div :class="$style.group">
					<N8nInputLabel
						:label="i18n.baseText('mcpServers.logs.filter.status')"
						:input-name="statusSelectId"
						:bold="false"
						size="small"
						color="text-base"
					/>
					<N8nSelect2
						:id="statusSelectId"
						:model-value="modelValue.status"
						:items="statusOptions"
						size="small"
						data-test-id="mcp-server-logs-filter-status"
						@update:model-value="onStatusChange"
					/>
				</div>

				<div :class="$style.group">
					<N8nInputLabel
						:label="i18n.baseText('mcpServers.logs.filter.dateRange')"
						:input-name="startDateId"
						:bold="false"
						size="small"
						color="text-base"
					/>
					<div :class="$style.dates">
						<!-- N8nInput does not support datetime-local inputs, so a native input is styled with input tokens. -->
						<input
							:id="startDateId"
							type="datetime-local"
							:value="modelValue.startDate"
							:aria-label="i18n.baseText('mcpServers.logs.filter.startDate')"
							:class="$style.dateInput"
							data-test-id="mcp-server-logs-filter-start-date"
							@input="onDateInput('startDate', $event)"
						/>
						<N8nText size="small" color="text-light" :class="$style.dateDivider">
							{{ i18n.baseText('mcpServers.logs.filter.to') }}
						</N8nText>
						<input
							:id="endDateId"
							type="datetime-local"
							:value="modelValue.endDate"
							:aria-label="i18n.baseText('mcpServers.logs.filter.endDate')"
							:class="$style.dateInput"
							data-test-id="mcp-server-logs-filter-end-date"
							@input="onDateInput('endDate', $event)"
						/>
					</div>
				</div>

				<div v-if="hasFilters" :class="$style.footer">
					<N8nButton
						variant="ghost"
						size="small"
						:label="i18n.baseText('mcpServers.logs.filter.reset')"
						data-test-id="mcp-server-logs-filter-reset"
						@click="emit('reset')"
					/>
				</div>
			</div>
		</template>
	</N8nPopover>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.popoverContent {
	padding: var(--spacing--sm);
}

.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.dates {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.dateDivider {
	text-align: center;
}

.dateInput {
	box-sizing: border-box;
	width: 100%;
	min-height: var(--spacing--xl);
	padding: var(--spacing--4xs) var(--spacing--2xs);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--surface);
	color: var(--text-color);
	font-family: inherit;
	font-size: var(--font-size--2xs);

	@include focus.focus-visible-ring;
}

.footer {
	display: flex;
	justify-content: flex-end;
	padding-top: var(--spacing--3xs);
	border-top: var(--border);
}
</style>
