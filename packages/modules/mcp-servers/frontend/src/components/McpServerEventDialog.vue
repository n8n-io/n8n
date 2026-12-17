<script setup lang="ts">
import {
	mcpServerEventDefinitionSchema,
	normalizeMcpServerEventFilter,
	type McpServerEventDefinition,
	type McpServerEventFilter,
	type McpServerResponse,
	type UpdateMcpServerDto,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAlertDialog,
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nIconButton,
	N8nInput,
	N8nInputLabel,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref } from 'vue';

import { updateMcpServer } from '../mcp-servers.api';
import McpServerToolModalShell from './McpServerToolModalShell.vue';

const props = defineProps<{
	server: McpServerResponse;
	event?: McpServerEventDefinition;
	canUpdate: boolean;
}>();
const emit = defineEmits<{ close: []; saved: [server: McpServerResponse] }>();
const rootStore = useRootStore();
const toast = useToast();
const i18n = useI18n();

// The PATCH replaces all events. Use the version that supplied the list when this dialog opened.
const { id, projectId, draftVersionId, events = [], publishState } = props.server;
const published = publishState.status === 'published';
// An event in a published server with no pending changes can be sent now.
const hint = !props.event
	? 'mcpServers.events.hint.add'
	: published && !publishState.hasPendingChanges
		? 'mcpServers.events.hint.send'
		: 'mcpServers.events.hint.publish';
const name = ref(props.event?.name ?? '');
const description = ref(props.event?.description ?? '');
const saving = ref(false);
const confirming = ref(false);
const disabled = computed(() => !props.canUpdate || saving.value);

const nameError = computed(() => {
	if (!mcpServerEventDefinitionSchema.shape.name.safeParse(name.value).success) {
		return i18n.baseText('mcpServers.events.name.invalid');
	}
	if (events.some((event) => event.id !== props.event?.id && event.name === name.value)) {
		return i18n.baseText('mcpServers.events.name.duplicate');
	}
	return '';
});
/** A Send MCP Event node keeps the event name, so a published rename stops it. */
const renamed = computed(
	() => published && !!props.event && !!name.value && name.value !== props.event.name,
);
const nameHelp = computed(() => {
	if (name.value && nameError.value) return { text: nameError.value, color: 'danger' as const };
	if (renamed.value) {
		const interpolate = { name: props.event?.name ?? '' };
		return {
			text: i18n.baseText('mcpServers.events.name.renamed', { interpolate }),
			color: 'warning' as const,
		};
	}
	return { text: i18n.baseText('mcpServers.events.name.hint'), color: 'text-light' as const };
});

const filterTypes = [
	{ value: 'string', label: i18n.baseText('type.string') },
	{ value: 'number', label: i18n.baseText('type.number') },
	{ value: 'boolean', label: i18n.baseText('type.boolean') },
];
let nextKey = 0;
function filterRow(filter: McpServerEventFilter) {
	return {
		key: nextKey++,
		name: filter.name,
		type: filter.type,
		values: filter.allowedValues?.join(', ') ?? '',
		original: filter,
	};
}

function toFilter(row: ReturnType<typeof filterRow>): string | McpServerEventFilter {
	const name = row.name.trim();
	const { type, values, original } = row;
	if (type === 'boolean') return { name, type };
	// Keep commas and spaces in stored strings until the user edits the list.
	if (type === original.type && values === original.allowedValues?.join(', ')) {
		return { name, type, allowedValues: original.allowedValues };
	}
	const parts = values
		.split(',')
		.map((part) => part.trim())
		.filter(Boolean);
	if (!parts.length) return type === 'string' ? name : { name, type };
	return { name, type, allowedValues: type === 'number' ? parts.map(Number) : parts };
}

const rows = ref((props.event?.filters ?? []).map(normalizeMcpServerEventFilter).map(filterRow));
const showValues = computed(() => rows.value.some((row) => row.type !== 'boolean'));
const filters = computed(() => rows.value.map(toFilter));
const filterSchema = mcpServerEventDefinitionSchema.shape.filters;
const invalidFilters = computed(() => !filterSchema.safeParse(filters.value).success);
const filterErrors = computed(() => {
	if (!invalidFilters.value) return [];
	const names = rows.value.map((row) => row.name.trim());
	return names.map((field, index) => {
		if (!field) return null;
		if (field.includes('.')) return { name: i18n.baseText('mcpServers.events.filters.nested') };
		if (!filterSchema.element.safeParse(field).success) {
			return { name: i18n.baseText('mcpServers.events.filters.invalid') };
		}
		if (names.indexOf(field) !== index) {
			return { name: i18n.baseText('mcpServers.events.filters.duplicate') };
		}
		if (!filterSchema.element.safeParse(filters.value[index]).success) {
			return {
				values: i18n.baseText(
					rows.value[index].type === 'number'
						? 'mcpServers.events.filters.number.invalid'
						: 'mcpServers.events.filters.string.invalid',
				),
			};
		}
		return null;
	});
});

async function save(next: NonNullable<UpdateMcpServerDto['events']>) {
	if (disabled.value) return;
	saving.value = true;
	try {
		const updated = await updateMcpServer(rootStore.restApiContext, projectId, id, {
			draftVersionId,
			events: next,
		});
		emit('saved', updated);
		emit('close');
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.events.saveError'));
	} finally {
		saving.value = false;
		confirming.value = false;
	}
}

function submit() {
	if (nameError.value || invalidFilters.value) return;
	const fields = { name: name.value, description: description.value, filters: filters.value };
	void save(
		props.event
			? events.map((event) => (event.id === props.event?.id ? { ...event, ...fields } : event))
			: [...events, fields],
	);
}
</script>

<template>
	<McpServerToolModalShell
		open
		:can-update="canUpdate"
		:busy="saving"
		size="2xlarge"
		:title="event?.name ?? i18n.baseText('mcpServers.events.add')"
		:aria-description="i18n.baseText('mcpServers.events.description')"
		@update:open="!$event && emit('close')"
	>
		<template #titlePrefix>
			<N8nIcon icon="workflow" :size="18" aria-hidden="true" />
		</template>
		<N8nCallout theme="secondary" icon="send">
			{{ i18n.baseText(hint) }}
		</N8nCallout>
		<N8nInputLabel
			:label="i18n.baseText('mcpServers.events.name.label')"
			input-name="mcp-event-name"
			size="small"
			:bold="false"
		>
			<N8nInput
				id="mcp-event-name"
				v-model="name"
				:class="$style.identifier"
				:maxlength="64"
				:disabled="disabled"
				:placeholder="i18n.baseText('mcpServers.events.name.placeholder')"
				aria-describedby="mcp-event-name-help"
				:aria-invalid="name && nameError ? 'true' : undefined"
			/>
			<N8nText
				id="mcp-event-name-help"
				tag="p"
				:class="$style.fieldHint"
				size="small"
				:color="nameHelp.color"
			>
				{{ nameHelp.text }}
			</N8nText>
		</N8nInputLabel>
		<N8nInputLabel
			:label="i18n.baseText('generic.description')"
			input-name="mcp-event-description"
			size="small"
			:bold="false"
		>
			<N8nInput
				id="mcp-event-description"
				v-model="description"
				type="textarea"
				:rows="3"
				:maxlength="500"
				:disabled="disabled"
				:placeholder="canUpdate ? i18n.baseText('mcpServers.events.description.placeholder') : ''"
				:aria-describedby="canUpdate ? 'mcp-event-description-help' : undefined"
			/>
			<N8nText
				v-if="canUpdate"
				id="mcp-event-description-help"
				tag="p"
				:class="$style.fieldHint"
				size="small"
				color="text-light"
			>
				{{ i18n.baseText('mcpServers.events.description.hint') }}
			</N8nText>
		</N8nInputLabel>
		<section v-if="canUpdate || rows.length" :class="$style.filters">
			<div :class="$style.title">
				<N8nText tag="h4" size="small" bold>
					{{ i18n.baseText('mcpServers.events.filters') }}
				</N8nText>
				<N8nText size="small" color="text-light">{{ rows.length }}</N8nText>
			</div>
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('mcpServers.events.filters.hint') }}
			</N8nText>
			<div v-if="rows.length" :class="$style.list">
				<N8nText tag="div" size="small" :class="$style.row">
					<span id="filter-name">{{ i18n.baseText('mcpServers.events.filters.name') }}</span>
					<span id="filter-type">{{ i18n.baseText('mcpServers.events.filters.type') }}</span>
					<span v-if="showValues" id="filter-values">
						{{ i18n.baseText('mcpServers.events.filters.values') }}
					</span>
				</N8nText>
				<div v-for="(row, index) in rows" :key="row.key" :class="$style.row">
					<N8nInput
						v-model="row.name"
						:class="$style.identifier"
						size="small"
						aria-labelledby="filter-name"
						:autofocus="!row.name"
						:aria-invalid="filterErrors[index]?.name ? 'true' : undefined"
						:aria-describedby="filterErrors[index]?.name ? `filter-error-${index}` : undefined"
						:disabled="disabled"
						:maxlength="64"
						:placeholder="i18n.baseText('mcpServers.events.filters.name.placeholder')"
					/>
					<N8nSelect2
						v-model="row.type"
						:items="filterTypes"
						aria-labelledby="filter-type"
						:disabled="disabled"
					/>
					<N8nInput
						v-if="row.type !== 'boolean'"
						v-model="row.values"
						size="small"
						aria-labelledby="filter-values"
						:aria-invalid="filterErrors[index]?.values ? 'true' : undefined"
						:aria-describedby="filterErrors[index]?.values ? `filter-error-${index}` : undefined"
						:disabled="disabled"
						:placeholder="
							canUpdate ? i18n.baseText(`mcpServers.events.filters.${row.type}.placeholder`) : ''
						"
					/>
					<N8nIconButton
						v-if="canUpdate"
						:class="$style.removeFilter"
						icon="trash-2"
						size="small"
						variant="ghost"
						:aria-label="i18n.baseText('mcpServers.events.filters.remove')"
						:disabled="saving"
						@click="rows.splice(index, 1)"
					/>
					<N8nText
						v-if="filterErrors[index]"
						:id="`filter-error-${index}`"
						size="small"
						color="danger"
						:class="$style.error"
					>
						{{ filterErrors[index]?.name ?? filterErrors[index]?.values }}
					</N8nText>
				</div>
			</div>
			<N8nText v-if="showValues && canUpdate" size="small" color="text-light">
				{{ i18n.baseText('mcpServers.events.filters.values.hint') }}
			</N8nText>
			<N8nButton
				v-if="canUpdate"
				:class="$style.addFilter"
				variant="ghost"
				icon="plus"
				size="small"
				:label="i18n.baseText('mcpServers.events.filters.add')"
				:disabled="saving || rows.length >= 10"
				@click="rows.push(filterRow({ name: '', type: 'string' }))"
			/>
		</section>
		<template #footerLeft>
			<N8nButton
				v-if="event && canUpdate"
				variant="ghost"
				icon="trash-2"
				:label="i18n.baseText('mcpServers.events.remove')"
				:disabled="saving"
				@click="confirming = true"
			/>
		</template>
		<template #footerActions>
			<N8nButton
				:label="i18n.baseText(event ? 'generic.save' : 'mcpServers.events.add')"
				:disabled="!!nameError || invalidFilters || saving"
				:loading="saving && !confirming"
				@click="submit"
			/>
		</template>
	</McpServerToolModalShell>
	<N8nAlertDialog
		v-if="event && canUpdate"
		stacked
		:open="confirming"
		:title="i18n.baseText('mcpServers.events.remove.title', { interpolate: { name: event.name } })"
		:description="i18n.baseText('mcpServers.events.remove.description')"
		:action-label="i18n.baseText('mcpServers.events.remove')"
		:cancel-label="i18n.baseText('generic.cancel')"
		action-variant="destructive"
		:loading="saving"
		@update:open="!saving && (confirming = $event)"
		@action="save(events.filter((item) => item.id !== event?.id))"
	/>
</template>

<style lang="scss" module>
.identifier :global(input) {
	font-family: var(--font-family--monospace);
}

.fieldHint {
	margin-block-start: var(--spacing--4xs);
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.filters {
	display: grid;
	gap: var(--spacing--2xs);
}

.list {
	border: var(--border);
	border-radius: var(--radius);
}

.row {
	display: grid;
	padding: var(--spacing--2xs) var(--spacing--xs);
	grid-template-columns: minmax(0, 1fr) 7rem minmax(0, 1.4fr) 2rem;
	align-items: center;
	gap: var(--spacing--2xs);

	& + & {
		border-top: var(--border);
	}
}

.error {
	grid-column: 1 / -1;
}

.removeFilter {
	grid-column: 4;
}

.addFilter {
	justify-self: start;
	margin-inline-start: calc(-1 * var(--spacing--2xs));
}
</style>
