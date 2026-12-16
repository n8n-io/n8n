<script setup lang="ts">
import { MCP_SERVER_EVENT_FILTERS_MAX_COUNT } from '@n8n/api-types';
import { N8nBadge, N8nButton, N8nIconButton, N8nInput, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, nextTick, ref, useId } from 'vue';

import {
	emptyFilterDraft,
	filterDraftErrors,
	type EventFilterDraft,
	type EventFilterDraftError,
} from '../utils/mcp-server-events';

// The filters of an event type: the payload fields that a client can filter on when it
// subscribes. One row for each field: its name, what it means, and the values it can have.
withDefaults(
	defineProps<{
		disabled?: boolean;
		/** Shows the filters as text, for a viewer and for a built-in event type. */
		readOnly?: boolean;
	}>(),
	{ disabled: false, readOnly: false },
);

const drafts = defineModel<EventFilterDraft[]>({ required: true });

const i18n = useI18n();
const baseId = useId();
const list = ref<HTMLElement | null>(null);

const ERROR_KEYS: Record<EventFilterDraftError, BaseTextKey> = {
	invalidName: 'mcpServers.events.filters.error.invalidName',
	duplicateName: 'mcpServers.events.filters.error.duplicateName',
	invalidOptions: 'mcpServers.events.filters.error.invalidOptions',
};

const errors = computed(() => filterDraftErrors(drafts.value));
const canAdd = computed(() => drafts.value.length < MCP_SERVER_EVENT_FILTERS_MAX_COUNT);
/** The read-only view lists only the rows with a name. */
const namedDrafts = computed(() => drafts.value.filter((draft) => draft.name.trim() !== ''));

function splitOptions(options: string): string[] {
	return options
		.split(',')
		.map((option) => option.trim())
		.filter((option) => option !== '');
}

function update(key: number, change: Partial<Omit<EventFilterDraft, 'key'>>) {
	drafts.value = drafts.value.map((draft) => (draft.key === key ? { ...draft, ...change } : draft));
}

async function add() {
	if (!canAdd.value) return;
	drafts.value = [...drafts.value, emptyFilterDraft()];
	await nextTick();
	const inputs = list.value?.querySelectorAll<HTMLInputElement>('input[data-filter-name]');
	inputs?.[inputs.length - 1]?.focus();
}

function remove(key: number) {
	drafts.value = drafts.value.filter((draft) => draft.key !== key);
}
</script>

<template>
	<section :class="$style.section" data-test-id="mcp-event-filters">
		<div :class="$style.title">
			<N8nText tag="h4" size="small" bold>
				{{ i18n.baseText('mcpServers.events.filters.title') }}
			</N8nText>
			<N8nText size="small" color="text-light">
				{{ readOnly ? namedDrafts.length : drafts.length }}
			</N8nText>
		</div>
		<N8nText tag="p" size="small" color="text-light">
			{{ i18n.baseText('mcpServers.events.filters.hint') }}
		</N8nText>

		<template v-if="readOnly">
			<N8nText
				v-if="namedDrafts.length === 0"
				size="small"
				color="text-light"
				data-test-id="mcp-event-filters-empty"
			>
				{{ i18n.baseText('mcpServers.events.filters.empty') }}
			</N8nText>
			<div v-else :class="$style.list" role="list">
				<div
					v-for="draft in namedDrafts"
					:key="draft.key"
					role="listitem"
					:class="$style.readonlyRow"
					data-test-id="mcp-event-filter-readonly"
				>
					<N8nText size="small" :class="$style.readonlyName">{{ draft.name }}</N8nText>
					<N8nText size="small" color="text-light" :class="$style.readonlyDescription">
						{{ draft.description }}
					</N8nText>
					<div v-if="splitOptions(draft.options).length > 0" :class="$style.options">
						<N8nBadge
							v-for="option in splitOptions(draft.options)"
							:key="option"
							variant="subtle"
							size="small"
						>
							{{ option }}
						</N8nBadge>
					</div>
				</div>
			</div>
		</template>

		<template v-else>
			<div v-if="drafts.length > 0" ref="list" :class="$style.list" role="list">
				<div
					v-for="(draft, index) in drafts"
					:key="draft.key"
					role="listitem"
					:class="$style.row"
					data-test-id="mcp-event-filter-row"
				>
					<div :class="$style.fields">
						<N8nInput
							:model-value="draft.name"
							size="small"
							:maxlength="64"
							:disabled="disabled"
							:placeholder="i18n.baseText('mcpServers.events.filters.name.placeholder')"
							:aria-label="i18n.baseText('mcpServers.events.filters.name.label')"
							:aria-invalid="errors[draft.key] ? 'true' : undefined"
							:aria-describedby="errors[draft.key] ? `${baseId}-error-${index}` : undefined"
							:class="$style.name"
							data-filter-name
							data-test-id="mcp-event-filter-name"
							@update:model-value="update(draft.key, { name: String($event ?? '') })"
						/>
						<N8nInput
							:model-value="draft.description"
							size="small"
							:maxlength="500"
							:disabled="disabled"
							:placeholder="i18n.baseText('mcpServers.events.filters.description.placeholder')"
							:aria-label="i18n.baseText('mcpServers.events.filters.description.label')"
							data-test-id="mcp-event-filter-description"
							@update:model-value="update(draft.key, { description: String($event ?? '') })"
						/>
						<N8nInput
							:model-value="draft.options"
							size="small"
							:disabled="disabled"
							:placeholder="i18n.baseText('mcpServers.events.filters.options.placeholder')"
							:aria-label="i18n.baseText('mcpServers.events.filters.options.label')"
							data-test-id="mcp-event-filter-options"
							@update:model-value="update(draft.key, { options: String($event ?? '') })"
						/>
						<N8nIconButton
							icon="trash-2"
							variant="ghost"
							size="small"
							:disabled="disabled"
							:aria-label="i18n.baseText('mcpServers.events.filters.remove')"
							data-test-id="mcp-event-filter-remove"
							@click="remove(draft.key)"
						/>
					</div>
					<N8nText
						v-if="errors[draft.key]"
						:id="`${baseId}-error-${index}`"
						tag="p"
						size="small"
						color="danger"
						data-test-id="mcp-event-filter-error"
					>
						{{ i18n.baseText(ERROR_KEYS[errors[draft.key]]) }}
					</N8nText>
				</div>
			</div>
			<div>
				<N8nButton
					variant="ghost"
					size="small"
					icon="plus"
					:label="i18n.baseText('mcpServers.events.filters.add')"
					:disabled="disabled || !canAdd"
					:class="$style.add"
					data-test-id="mcp-event-filter-add"
					@click="add"
				/>
			</div>
		</template>
	</section>
</template>

<style lang="scss" module>
.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.list {
	display: flex;
	flex-direction: column;
	border: var(--border);
	border-radius: var(--radius);
}

.row {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	padding: var(--spacing--2xs) var(--spacing--xs);

	& + & {
		border-top: var(--border);
	}
}

.fields {
	display: grid;
	grid-template-columns: minmax(0, 3fr) minmax(0, 5fr) minmax(0, 4fr) auto;
	align-items: center;
	gap: var(--spacing--2xs);
}

.name :global(input) {
	font-family: var(--font-family--monospace);
}

.add {
	margin-inline-start: calc(-1 * var(--spacing--2xs));
}

.readonlyRow {
	display: grid;
	grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
	align-items: baseline;
	gap: var(--spacing--3xs) var(--spacing--sm);
	padding: var(--spacing--2xs) var(--spacing--xs);

	& + & {
		border-top: var(--border);
	}
}

.readonlyName {
	font-family: var(--font-family--monospace);
	overflow-wrap: anywhere;
}

.readonlyDescription {
	overflow-wrap: anywhere;
}

.options {
	grid-column: 2;
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--4xs);
}
</style>
