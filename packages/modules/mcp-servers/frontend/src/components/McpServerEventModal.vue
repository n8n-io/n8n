<script setup lang="ts">
import type { McpServerEventTypeResponse, UpdateMcpServerEventDto } from '@n8n/api-types';
import { useClipboard } from '@n8n/composables/useClipboard';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nIconButton,
	N8nInput,
	N8nInputLabel,
	N8nLink,
	N8nText,
	N8nTimeAgo,
	N8nTooltip,
} from '@n8n/design-system';
import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, useId, watch } from 'vue';
import { useRouter } from 'vue-router';

import {
	removeMcpServerEvent,
	sendTestMcpServerEvent,
	updateMcpServerEvent,
} from '../mcp-servers.api';
import {
	EVENT_SOURCE_ICONS,
	filterDraftErrors,
	formatEventPayload,
	fromFilterDrafts,
	parseEventPayload,
	toFilterDrafts,
	type EventFilterDraft,
} from '../utils/mcp-server-events';
import McpServerCopyField from './McpServerCopyField.vue';
import McpServerEventFields from './McpServerEventFields.vue';
import McpServerEventFiltersEditor from './McpServerEventFiltersEditor.vue';
import McpServerEventJson from './McpServerEventJson.vue';
import McpServerToolModalShell from './McpServerToolModalShell.vue';

// The detail of one event type of a server: what it is, where it comes from, how often it
// happened, and a test send. A built-in event type is read-only, because n8n sets its fields.
const props = defineProps<{
	projectId: string;
	serverId: string;
	/** The open event type. `null` closes the modal. */
	event: McpServerEventTypeResponse | null;
	canUpdate: boolean;
}>();

const emit = defineEmits<{
	close: [];
	updated: [event: McpServerEventTypeResponse];
	removed: [event: McpServerEventTypeResponse];
}>();

const i18n = useI18n();
const toast = useToast();
const router = useRouter();
const rootStore = useRootStore();
const { copy, copied } = useClipboard();
const testErrorId = useId();

const FORM_TRIGGER_NODE_TYPE = 'n8n-nodes-base.formTrigger';

const SOURCE_LABELS: Record<McpServerEventTypeResponse['source'], BaseTextKey> = {
	trigger: 'mcpServers.events.source.trigger',
	workflow: 'mcpServers.events.source.workflow',
	builtin: 'mcpServers.events.source.builtin',
};

/** Kept across close, so the modal does not clear while it fades out. */
const displayed = ref<McpServerEventTypeResponse | null>(props.event);
const description = ref('');
const filters = ref<EventFilterDraft[]>([]);
const payload = ref('');
const testPayload = ref('{}');
const saving = ref(false);
const removing = ref(false);
const sending = ref(false);

watch(
	() => props.event,
	(event, previous) => {
		if (!event) return;
		displayed.value = event;
		if (previous && previous.id === event.id) return;
		description.value = event.description;
		filters.value = toFilterDrafts(event.filters);
		payload.value = formatEventPayload(event.payloadExample);
		testPayload.value = formatEventPayload(event.payloadExample) || '{}';
		saving.value = false;
		removing.value = false;
		sending.value = false;
	},
	{ immediate: true },
);

const open = computed({
	get: () => props.event !== null,
	set: (value: boolean) => {
		if (!value) emit('close');
	},
});

/** n8n sets the fields of a built-in event type, so a builder cannot change them. */
const editable = computed(() => props.canUpdate && displayed.value?.source !== 'builtin');
const busy = computed(() => saving.value || removing.value || sending.value);
const filtersInvalid = computed(() => Object.keys(filterDraftErrors(filters.value)).length > 0);
const parsedPayload = computed(() => parseEventPayload(payload.value));
const parsedTestPayload = computed(() => parseEventPayload(testPayload.value));

const NodeTypeIcon = computed(() => componentRegistry.get('node-type-icon'));
const triggerNodeType = computed(() => {
	const name = displayed.value?.triggerNodeType;
	if (!name) return null;
	const types = capabilityRegistry.tryUse(capabilities.typeDescriptions);
	return types?.nodeTypes().find((nodeType) => nodeType.name === name) ?? null;
});
/** For a `trigger` event: the name of the node type, or of the node when the type is unknown. */
const triggerLabel = computed(
	() => triggerNodeType.value?.displayName ?? displayed.value?.triggerNodeName ?? null,
);
/** The URL of a form trigger is a page that a person opens. The URL of a webhook is not. */
const isFormTrigger = computed(() => displayed.value?.triggerNodeType === FORM_TRIGGER_NODE_TYPE);
const workflowHref = computed(() => {
	const workflowId = displayed.value?.workflowId;
	if (!workflowId) return null;
	return router.resolve({ name: VIEWS.WORKFLOW, params: { workflowId } }).href;
});

async function onCopyName() {
	if (displayed.value) await copy(displayed.value.name);
}

/** Only the fields that the builder changed. */
function changes(event: McpServerEventTypeResponse): UpdateMcpServerEventDto {
	const result: UpdateMcpServerEventDto = {};
	const nextDescription = description.value.trim();
	if (nextDescription !== event.description) result.description = nextDescription;
	const nextFilters = fromFilterDrafts(filters.value);
	if (JSON.stringify(nextFilters) !== JSON.stringify(event.filters)) result.filters = nextFilters;
	if (parsedPayload.value.ok) {
		const nextPayload = parsedPayload.value.value;
		if (JSON.stringify(nextPayload) !== JSON.stringify(event.payloadExample)) {
			result.payloadExample = nextPayload;
		}
	}
	return result;
}

async function onSave() {
	const event = props.event;
	if (!event || !editable.value || busy.value) return;
	if (filtersInvalid.value || !parsedPayload.value.ok) return;
	const body = changes(event);
	if (Object.keys(body).length === 0) {
		emit('close');
		return;
	}
	saving.value = true;
	try {
		const updated = await updateMcpServerEvent(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			event.id,
			body,
		);
		emit('updated', updated);
		if (props.event?.id === event.id) emit('close');
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.events.saveError'));
	} finally {
		saving.value = false;
	}
}

async function onRemove() {
	const event = props.event;
	if (!event || !props.canUpdate || busy.value) return;
	removing.value = true;
	try {
		await removeMcpServerEvent(rootStore.restApiContext, props.projectId, props.serverId, event.id);
		emit('removed', event);
		// The toast title capitalizes its first letter, so the exact event name goes in the message.
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('mcpServers.events.removed'),
			message: event.name,
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.events.removeError'));
	} finally {
		removing.value = false;
	}
}

async function onSendTest() {
	const event = props.event;
	if (!event || !props.canUpdate || busy.value || !parsedTestPayload.value.ok) return;
	sending.value = true;
	try {
		const { occurrence } = await sendTestMcpServerEvent(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			event.id,
			parsedTestPayload.value.value ?? {},
		);
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('mcpServers.events.test.sent'),
			message: i18n.baseText('mcpServers.events.test.sent.message', {
				adjustToNumber: occurrence.deliveryCount,
				interpolate: { count: String(occurrence.deliveryCount) },
			}),
		});
		emit('updated', {
			...event,
			occurrenceCount: event.occurrenceCount + 1,
			lastOccurredAt: occurrence.createdAt,
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.events.test.error'));
	} finally {
		sending.value = false;
	}
}
</script>

<template>
	<McpServerToolModalShell
		v-model:open="open"
		:title="displayed?.name ?? ''"
		:aria-description="i18n.baseText('mcpServers.events.modal.ariaDescription')"
		:can-update="editable"
		:saving="saving"
		:save-disabled="filtersInvalid || !parsedPayload.ok"
		:busy="busy"
		@save="onSave"
	>
		<template #titlePrefix>
			<component
				:is="NodeTypeIcon"
				v-if="NodeTypeIcon && triggerNodeType"
				:node-type="triggerNodeType"
				:size="18"
			/>
			<N8nIcon v-else-if="displayed" :icon="EVENT_SOURCE_ICONS[displayed.source]" :size="18" />
		</template>

		<template #headerActions>
			<N8nTooltip
				:content="copied ? i18n.baseText('generic.copied') : i18n.baseText('generic.copy')"
				placement="bottom"
			>
				<N8nIconButton
					:icon="copied ? 'check' : 'copy'"
					variant="ghost"
					size="small"
					:aria-label="i18n.baseText('mcpServers.events.modal.copyName')"
					data-test-id="mcp-event-dialog-copy-name"
					@click="onCopyName"
				/>
			</N8nTooltip>
		</template>

		<div v-if="displayed" :class="$style.container" data-test-id="mcp-event-dialog">
			<N8nCallout v-if="!displayed.active" theme="warning" data-test-id="mcp-event-dialog-inactive">
				{{ i18n.baseText('mcpServers.events.inactive') }}
			</N8nCallout>

			<dl :class="$style.facts" data-test-id="mcp-event-dialog-facts">
				<div :class="$style.fact">
					<dt>
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('mcpServers.events.modal.source') }}
						</N8nText>
					</dt>
					<dd :class="$style.factValue" data-test-id="mcp-event-dialog-source">
						<N8nText size="small" bold color="text-dark">
							{{ i18n.baseText(SOURCE_LABELS[displayed.source]) }}
						</N8nText>
						<N8nText v-if="triggerLabel" size="small" color="text-light">
							{{ triggerLabel }}
						</N8nText>
					</dd>
				</div>
				<div :class="$style.fact">
					<dt>
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('mcpServers.events.modal.occurrences') }}
						</N8nText>
					</dt>
					<dd :class="$style.factValue" data-test-id="mcp-event-dialog-occurrences">
						<N8nText size="small" bold color="text-dark">{{ displayed.occurrenceCount }}</N8nText>
					</dd>
				</div>
				<div :class="$style.fact">
					<dt>
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('mcpServers.events.modal.lastOccurrence') }}
						</N8nText>
					</dt>
					<dd :class="$style.factValue" data-test-id="mcp-event-dialog-last-occurrence">
						<N8nText size="small" bold color="text-dark">
							<N8nTimeAgo
								v-if="displayed.lastOccurredAt"
								:date="displayed.lastOccurredAt"
								capitalize
							/>
							<template v-else>{{ i18n.baseText('mcpServers.events.modal.never') }}</template>
						</N8nText>
					</dd>
				</div>
			</dl>

			<div
				v-if="displayed.source === 'trigger' && displayed.triggerUrl"
				:class="$style.section"
				data-test-id="mcp-event-dialog-trigger-url"
			>
				<div :class="$style.sectionHeader">
					<N8nText tag="h4" size="small" bold>
						{{ i18n.baseText('mcpServers.events.modal.triggerUrl') }}
					</N8nText>
					<N8nLink
						v-if="isFormTrigger"
						:to="displayed.triggerUrl"
						new-window
						rel="noopener noreferrer"
						size="small"
						:class="$style.openWorkflow"
						data-test-id="mcp-event-dialog-open-form"
					>
						{{ i18n.baseText('mcpServers.events.modal.openForm') }}
						<N8nIcon icon="external-link" size="xsmall" />
					</N8nLink>
				</div>
				<McpServerCopyField
					:value="displayed.triggerUrl"
					:label="i18n.baseText('mcpServers.events.modal.triggerUrl')"
				/>
				<N8nText tag="p" size="small" color="text-light">
					{{
						isFormTrigger
							? i18n.baseText('mcpServers.events.modal.triggerUrl.hint.form')
							: i18n.baseText('mcpServers.events.modal.triggerUrl.hint.webhook')
					}}
				</N8nText>
			</div>

			<div
				v-if="displayed.source === 'trigger' && workflowHref"
				:class="$style.sourceLine"
				data-test-id="mcp-event-dialog-workflow"
			>
				<N8nText size="small" color="text-light" :class="$style.sourceLabel">
					{{ i18n.baseText('mcpServers.events.modal.workflowHint') }}
				</N8nText>
				<N8nLink
					:to="workflowHref"
					new-window
					size="small"
					:class="$style.openWorkflow"
					data-test-id="mcp-event-dialog-open-workflow"
				>
					{{ i18n.baseText('mcpServers.tools.modal.openWorkflow') }}
					<N8nIcon icon="external-link" size="xsmall" />
				</N8nLink>
			</div>
			<N8nCallout
				v-else-if="displayed.source === 'workflow'"
				theme="secondary"
				icon="send"
				data-test-id="mcp-event-dialog-workflow-hint"
			>
				{{ i18n.baseText('mcpServers.events.add.workflow.hint') }}
			</N8nCallout>

			<McpServerEventFields
				v-if="editable"
				v-model:description="description"
				v-model:filters="filters"
				v-model:payload="payload"
				show-payload
				:disabled="busy"
			/>
			<template v-else>
				<div :class="$style.section">
					<N8nText tag="h4" size="small" bold>
						{{ i18n.baseText('mcpServers.events.description.label') }}
					</N8nText>
					<N8nText
						tag="p"
						size="small"
						:color="displayed.description ? 'text-dark' : 'text-light'"
						:class="$style.preWrap"
						data-test-id="mcp-event-dialog-description-readonly"
					>
						{{ displayed.description || i18n.baseText('mcpServers.tools.row.noDescription') }}
					</N8nText>
				</div>
				<McpServerEventFiltersEditor v-model="filters" read-only />
				<div v-if="displayed.payloadExample" :class="$style.section">
					<N8nText tag="h4" size="small" bold>
						{{ i18n.baseText('mcpServers.events.payload.label') }}
					</N8nText>
					<pre
						:class="$style.code"
						data-test-id="mcp-event-dialog-payload-readonly"
					><McpServerEventJson :value="displayed.payloadExample" pretty /></pre>
				</div>
			</template>

			<section v-if="canUpdate" :class="$style.test" data-test-id="mcp-event-dialog-test">
				<div :class="$style.section">
					<N8nText tag="h4" size="small" bold>
						{{ i18n.baseText('mcpServers.events.test.title') }}
					</N8nText>
					<N8nText tag="p" size="small" color="text-light">
						{{ i18n.baseText('mcpServers.events.test.hint') }}
					</N8nText>
				</div>
				<N8nInputLabel
					:label="i18n.baseText('mcpServers.events.test.payload')"
					:bold="false"
					size="small"
				>
					<N8nInput
						v-model="testPayload"
						type="textarea"
						:rows="4"
						:disabled="busy"
						:aria-invalid="parsedTestPayload.ok ? undefined : 'true'"
						:aria-describedby="parsedTestPayload.ok ? undefined : testErrorId"
						:class="$style.monospace"
						data-test-id="mcp-event-dialog-test-payload"
					/>
				</N8nInputLabel>
				<div :class="$style.testFooter">
					<N8nText
						v-if="!parsedTestPayload.ok"
						:id="testErrorId"
						tag="p"
						size="small"
						color="danger"
						data-test-id="mcp-event-dialog-test-error"
					>
						{{ i18n.baseText('mcpServers.events.payload.invalid') }}
					</N8nText>
					<N8nButton
						variant="outline"
						size="small"
						icon="send"
						:label="i18n.baseText('mcpServers.events.test.send')"
						:loading="sending"
						:disabled="busy || !parsedTestPayload.ok"
						:class="$style.testSend"
						data-test-id="mcp-event-dialog-send-test"
						@click="onSendTest"
					/>
				</div>
			</section>
		</div>

		<template v-if="canUpdate" #footerLeft>
			<N8nButton
				variant="ghost"
				icon="trash-2"
				:label="i18n.baseText('mcpServers.tools.row.remove')"
				:loading="removing"
				:disabled="busy"
				data-test-id="mcp-event-dialog-remove"
				@click="onRemove"
			/>
		</template>
	</McpServerToolModalShell>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.facts {
	display: grid;
	grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr);
	margin: 0;
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--subtle);
}

.fact {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
	padding: var(--spacing--xs) var(--spacing--sm);

	& + & {
		border-inline-start: var(--border);
	}
}

.factValue {
	display: flex;
	align-items: baseline;
	flex-wrap: wrap;
	gap: var(--spacing--3xs);
	margin: 0;
}

.sourceLine {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	padding: var(--spacing--2xs) var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--subtle);
}

.sourceLabel {
	min-width: 0;
	@include utils.utils-ellipsis;
}

.openWorkflow {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	flex-shrink: 0;
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.sectionHeader {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.preWrap {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.code {
	margin: 0;
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--subtle);
}

.test {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding-top: var(--spacing--md);
	border-top: var(--border);
}

.testFooter {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.testSend {
	margin-inline-start: auto;
}

.monospace :global(textarea) {
	font-family: var(--font-family--monospace);
	resize: vertical;
}
</style>
