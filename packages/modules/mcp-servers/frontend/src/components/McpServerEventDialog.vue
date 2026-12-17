<script setup lang="ts">
import {
	mcpServerEventDefinitionSchema,
	type McpServerEventDefinition,
	type McpServerResponse,
	type UpdateMcpServerDto,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAlertDialog,
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref } from 'vue';

import { updateMcpServer } from '../mcp-servers.api';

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
const { id, projectId, draftVersionId, events = [] } = props.server;
const name = ref(props.event?.name ?? '');
const description = ref(props.event?.description ?? '');
const filterText = ref(props.event?.filters.join(', ') ?? '');
const saving = ref(false);
const confirming = ref(false);

const nameError = computed(() => {
	if (!mcpServerEventDefinitionSchema.shape.name.safeParse(name.value).success) {
		return i18n.baseText('mcpServers.events.name.invalid');
	}
	if (events.some((event) => event.id !== props.event?.id && event.name === name.value)) {
		return i18n.baseText('mcpServers.events.name.duplicate');
	}
	return '';
});
const filters = computed(() =>
	filterText.value.trim() ? filterText.value.split(',').map((field) => field.trim()) : [],
);
const invalidFilters = computed(
	() => !mcpServerEventDefinitionSchema.shape.filters.safeParse(filters.value).success,
);

async function save(next: NonNullable<UpdateMcpServerDto['events']>) {
	if (saving.value || !props.canUpdate) return;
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
	<N8nDialog
		open
		size="medium"
		:header="
			canUpdate
				? i18n.baseText(event ? 'mcpServers.events.edit' : 'mcpServers.events.add')
				: event?.name
		"
		:aria-description="i18n.baseText('mcpServers.events.hint')"
		@update:open="!$event && !saving && emit('close')"
	>
		<N8nDialogBody :class="$style.form">
			<N8nInputLabel :label="i18n.baseText('generic.name')" input-name="mcp-event-name">
				<N8nInput
					id="mcp-event-name"
					v-model="name"
					:maxlength="64"
					:disabled="!canUpdate || saving"
					:placeholder="i18n.baseText('mcpServers.events.name.placeholder')"
					:aria-describedby="nameError ? 'mcp-event-name-help' : undefined"
					:aria-invalid="name && nameError ? 'true' : undefined"
				/>
				<N8nText
					v-if="nameError"
					id="mcp-event-name-help"
					size="small"
					:color="name ? 'danger' : 'text-light'"
				>
					{{ nameError }}
				</N8nText>
			</N8nInputLabel>
			<N8nInputLabel
				:label="i18n.baseText('generic.description')"
				input-name="mcp-event-description"
			>
				<N8nInput
					id="mcp-event-description"
					v-model="description"
					type="textarea"
					:maxlength="500"
					:disabled="!canUpdate || saving"
				/>
			</N8nInputLabel>
			<N8nInputLabel
				:label="i18n.baseText('mcpServers.events.filters')"
				input-name="mcp-event-filters"
			>
				<N8nInput
					id="mcp-event-filters"
					v-model="filterText"
					:disabled="!canUpdate || saving"
					:placeholder="i18n.baseText('mcpServers.events.filters.placeholder')"
					aria-describedby="mcp-event-filters-help"
					:aria-invalid="invalidFilters ? 'true' : undefined"
				/>
				<N8nText
					id="mcp-event-filters-help"
					size="small"
					:color="invalidFilters ? 'danger' : 'text-light'"
				>
					{{
						i18n.baseText(
							invalidFilters
								? 'mcpServers.events.filters.invalid'
								: 'mcpServers.events.filters.hint',
						)
					}}
				</N8nText>
			</N8nInputLabel>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				v-if="event && canUpdate"
				variant="ghost"
				icon="trash-2"
				:class="$style.remove"
				:label="i18n.baseText('mcpServers.events.remove')"
				:disabled="saving"
				@click="confirming = true"
			/>
			<N8nButton
				variant="outline"
				:label="i18n.baseText(canUpdate ? 'generic.cancel' : 'generic.close')"
				:disabled="saving"
				@click="emit('close')"
			/>
			<N8nButton
				v-if="canUpdate"
				:label="i18n.baseText('generic.save')"
				:disabled="!!nameError || invalidFilters || saving"
				:loading="saving && !confirming"
				@click="submit"
			/>
		</N8nDialogFooter>
	</N8nDialog>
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
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	--n8n-dialog-body--padding-block-end: var(--spacing--md);
}

.remove {
	margin-inline-end: auto;
}
</style>
