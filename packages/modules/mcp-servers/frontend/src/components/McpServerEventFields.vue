<script setup lang="ts">
import {
	MCP_SERVER_EVENT_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_EVENT_NAME_MAX_LENGTH,
} from '@n8n/api-types';
import { N8nInput, N8nInputLabel, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, useId } from 'vue';

import { parseEventPayload, type EventFilterDraft } from '../utils/mcp-server-events';
import McpServerEventFiltersEditor from './McpServerEventFiltersEditor.vue';

// The form of an event type: name, description, filters, and example payload. The add modal
// shows all of them. The detail modal hides the name, because the name does not change.
const props = withDefaults(
	defineProps<{
		showName?: boolean;
		/** Why the name is not correct. `null` for a good name. */
		nameError?: 'invalid' | 'taken' | null;
		showPayload?: boolean;
		disabled?: boolean;
	}>(),
	{ showName: false, nameError: null, showPayload: false, disabled: false },
);

const name = defineModel<string>('name', { default: '' });
const description = defineModel<string>('description', { required: true });
const filters = defineModel<EventFilterDraft[]>('filters', { required: true });
/** The text of the example payload. No text means no example. */
const payload = defineModel<string>('payload', { default: '' });

const i18n = useI18n();
const nameErrorId = useId();
const payloadErrorId = useId();

const payloadInvalid = computed(() => !parseEventPayload(payload.value).ok);
/** An empty name shows the hint, not an error, until the builder types. */
const visibleNameError = computed(() => (name.value === '' ? null : props.nameError));
</script>

<template>
	<div :class="$style.fields">
		<div v-if="showName">
			<N8nInputLabel
				:label="i18n.baseText('mcpServers.events.name.label')"
				:bold="false"
				size="small"
			>
				<N8nInput
					v-model="name"
					:maxlength="MCP_SERVER_EVENT_NAME_MAX_LENGTH"
					:disabled="disabled"
					:placeholder="i18n.baseText('mcpServers.events.name.placeholder')"
					:aria-invalid="visibleNameError ? 'true' : undefined"
					:aria-describedby="nameErrorId"
					:class="$style.monospace"
					data-test-id="mcp-event-name-input"
				/>
			</N8nInputLabel>
			<N8nText
				:id="nameErrorId"
				tag="p"
				size="small"
				:color="visibleNameError ? 'danger' : 'text-light'"
				:class="$style.fieldFooter"
				:data-test-id="visibleNameError ? 'mcp-event-name-error' : 'mcp-event-name-hint'"
			>
				{{
					visibleNameError === 'taken'
						? i18n.baseText('mcpServers.events.name.taken')
						: visibleNameError === 'invalid'
							? i18n.baseText('mcpServers.events.name.invalid')
							: i18n.baseText('mcpServers.events.name.hint')
				}}
			</N8nText>
		</div>

		<div>
			<N8nInputLabel
				:label="i18n.baseText('mcpServers.events.description.label')"
				:bold="false"
				size="small"
			>
				<N8nInput
					v-model="description"
					type="textarea"
					:rows="3"
					:maxlength="MCP_SERVER_EVENT_DESCRIPTION_MAX_LENGTH"
					:disabled="disabled"
					:placeholder="i18n.baseText('mcpServers.events.description.placeholder')"
					:class="$style.resizable"
					data-test-id="mcp-event-description-input"
				/>
			</N8nInputLabel>
			<N8nText tag="p" size="small" color="text-light" :class="$style.fieldFooter">
				{{ i18n.baseText('mcpServers.events.description.hint') }}
			</N8nText>
		</div>

		<McpServerEventFiltersEditor v-model="filters" :disabled="disabled" />

		<div v-if="showPayload">
			<N8nInputLabel
				:label="i18n.baseText('mcpServers.events.payload.label')"
				:bold="false"
				size="small"
			>
				<N8nInput
					v-model="payload"
					type="textarea"
					:rows="5"
					:disabled="disabled"
					:placeholder="i18n.baseText('mcpServers.events.payload.placeholder')"
					:aria-invalid="payloadInvalid ? 'true' : undefined"
					:aria-describedby="payloadErrorId"
					:class="[$style.monospace, $style.resizable]"
					data-test-id="mcp-event-payload-input"
				/>
			</N8nInputLabel>
			<N8nText
				:id="payloadErrorId"
				tag="p"
				size="small"
				:color="payloadInvalid ? 'danger' : 'text-light'"
				:class="$style.fieldFooter"
				:data-test-id="payloadInvalid ? 'mcp-event-payload-error' : 'mcp-event-payload-hint'"
			>
				{{
					payloadInvalid
						? i18n.baseText('mcpServers.events.payload.invalid')
						: i18n.baseText('mcpServers.events.payload.hint')
				}}
			</N8nText>
		</div>
	</div>
</template>

<style lang="scss" module>
.fields {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.fieldFooter {
	margin-block-start: var(--spacing--4xs);
}

.monospace :global(input),
.monospace :global(textarea) {
	font-family: var(--font-family--monospace);
}

.resizable :global(textarea) {
	resize: vertical;
}
</style>
