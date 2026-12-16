<script setup lang="ts">
import {
	MCP_SERVER_BUILTIN_EVENTS,
	type McpServerBuiltinEventKind,
	type McpServerEventSource,
	type McpServerEventTriggerNode,
	type McpServerEventTypeResponse,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nText,
	type IconName,
} from '@n8n/design-system';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type SlotNodeConnectionItem,
	type SlotNodeToolSettingsInstance,
	type SlotNodeToolSettingsProps,
	type SlotNodeTypeIconProps,
	type SlotToolConnectionItem,
} from '@n8n/frontend-module-sdk';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';

import { addMcpServerEvent } from '../mcp-servers.api';
import {
	defaultEventName,
	EVENT_SOURCE_ICONS,
	eventNameError,
	eventTriggerNodeTypes,
	filterDraftErrors,
	fromFilterDrafts,
	latestNodeTypeVersion,
	parseEventPayload,
	type EventFilterDraft,
} from '../utils/mcp-server-events';
import McpServerAddModal from './McpServerAddModal.vue';
import McpServerEventFields from './McpServerEventFields.vue';

type INode = SlotNodeToolSettingsProps['initialNode'];
type NodeCredentials = NonNullable<INode['credentials']>;
type TriggerCredential = NonNullable<McpServerEventTriggerNode['credentials']>[string];
type NodeTypeDescription = NonNullable<SlotNodeTypeIconProps['nodeType']>;

/**
 * `source`: the builder chooses where the occurrences come from. `pick`: the list of trigger
 * nodes. `trigger`, `workflow`, and `builtin`: the second step of each source.
 */
type Step = 'source' | 'pick' | McpServerEventSource;

const props = defineProps<{
	projectId: string;
	serverId: string;
	/** The event types that the server has. Their names are taken. */
	events: McpServerEventTypeResponse[];
}>();

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	added: [event: McpServerEventTypeResponse];
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const typeDescriptions = () => capabilityRegistry.use(capabilities.typeDescriptions);

const NodeToolSettings = computed(() => componentRegistry.get('node-tool-settings'));
const NodeTypeIcon = computed(() => componentRegistry.get('node-type-icon'));
const settings = ref<SlotNodeToolSettingsInstance | null>(null);
const body = useTemplateRef<HTMLElement>('body');

/** The trigger node of an event type is alone in its workflow, so no node name is taken. */
const NO_NODE_NAMES: string[] = [];

const FOCUSABLE_FIELD =
	'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), button:not([disabled])';

const SOURCES: Array<{ source: McpServerEventSource; title: BaseTextKey; text: BaseTextKey }> = [
	{
		source: 'trigger',
		title: 'mcpServers.events.add.source.trigger.title',
		text: 'mcpServers.events.add.source.trigger.description',
	},
	{
		source: 'workflow',
		title: 'mcpServers.events.add.source.workflow.title',
		text: 'mcpServers.events.add.source.workflow.description',
	},
	{
		source: 'builtin',
		title: 'mcpServers.events.add.source.builtin.title',
		text: 'mcpServers.events.add.source.builtin.description',
	},
];

const step = ref<Step>('source');
const nodeTypes = ref<NodeTypeDescription[]>([]);
const loadingNodeTypes = ref(false);
const latestNodeTypesFetch = useLatestFetch();

/** The trigger node of the `trigger` step, as the settings form gets it. */
const initialNode = ref<INode | null>(null);
const nodeName = ref('');
const nodeValid = ref(false);
const restricted = ref(false);
const nestedDialogOpen = ref(false);
const submitCount = ref(0);

const name = ref('');
/** The builder typed a name, so a newly chosen trigger node does not replace it. */
const nameEdited = ref(false);
const description = ref('');
const filters = ref<EventFilterDraft[]>([]);
const payload = ref('');

const saving = ref(false);
const addingBuiltin = ref<McpServerBuiltinEventKind | null>(null);
/** Each open of the modal is one session. A response of an older session changes nothing. */
let session = 0;

const takenNames = computed(() => new Set(props.events.map((event) => event.name)));
const busy = computed(() => saving.value || addingBuiltin.value !== null);
const nameError = computed(() => eventNameError(name.value, takenNames.value));
const filtersInvalid = computed(() => Object.keys(filterDraftErrors(filters.value)).length > 0);
const parsedPayload = computed(() => parseEventPayload(payload.value));
const fieldsValid = computed(
	() =>
		nameError.value === null &&
		!filtersInvalid.value &&
		(step.value !== 'workflow' || parsedPayload.value.ok),
);

const selectedNodeType = computed(() => {
	const node = initialNode.value;
	if (!node) return null;
	return nodeTypes.value.find(({ name: typeName }) => typeName === node.type) ?? null;
});

const title = computed(() => {
	switch (step.value) {
		case 'pick':
			return i18n.baseText('mcpServers.events.add.pick.title');
		case 'trigger':
			return nodeName.value || i18n.baseText('mcpServers.events.add.title');
		case 'workflow':
			return i18n.baseText('mcpServers.events.add.source.workflow.title');
		case 'builtin':
			return i18n.baseText('mcpServers.events.add.source.builtin.title');
		default:
			return i18n.baseText('mcpServers.events.add.title');
	}
});

const titleIcon = computed<IconName>(() =>
	step.value === 'source' || step.value === 'pick'
		? 'satellite-dish'
		: EVENT_SOURCE_ICONS[step.value],
);

const items = computed<SlotNodeConnectionItem[]>(() =>
	nodeTypes.value.map((nodeType) => ({
		id: `nodeType:${nodeType.name}`,
		kind: 'node',
		nodeTypeName: nodeType.name,
		title: nodeType.displayName,
		description: nodeType.description,
		status: 'none',
		category: 'app-action',
	})),
);

const builtinEvents = computed(() =>
	(Object.keys(MCP_SERVER_BUILTIN_EVENTS) as McpServerBuiltinEventKind[]).map((kind) => ({
		kind,
		...MCP_SERVER_BUILTIN_EVENTS[kind],
		added: props.events.some(
			(event) => event.builtinKind === kind || event.name === MCP_SERVER_BUILTIN_EVENTS[kind].name,
		),
	})),
);

function resetTrigger() {
	initialNode.value = null;
	nodeName.value = '';
	nodeValid.value = false;
	restricted.value = false;
	nestedDialogOpen.value = false;
	submitCount.value = 0;
}

function resetFields() {
	name.value = '';
	nameEdited.value = false;
	description.value = '';
	filters.value = [];
	payload.value = '';
}

watch(
	open,
	() => {
		session++;
		step.value = 'source';
		saving.value = false;
		addingBuiltin.value = null;
		latestNodeTypesFetch.invalidate();
		resetTrigger();
		resetFields();
	},
	{ immediate: true },
);

/**
 * A step change hides the element that has focus, for example the card of a source. The browser
 * then moves focus to <body>, outside the dialog, and Escape no longer closes it. The shared
 * modal moves focus itself when the list of trigger nodes shows or hides.
 */
watch(step, async (next, previous) => {
	if (next === 'pick' || previous === 'pick') return;
	await nextTick();
	const root = body.value;
	if (!root || root.contains(document.activeElement)) return;
	(root.querySelector<HTMLElement>(FOCUSABLE_FIELD) ?? root).focus();
});

async function loadNodeTypes() {
	const isLatest = latestNodeTypesFetch.next();
	loadingNodeTypes.value = true;
	try {
		const types = typeDescriptions();
		await types.load();
		if (isLatest()) nodeTypes.value = eventTriggerNodeTypes(types.nodeTypes());
	} catch (error) {
		if (!isLatest()) return;
		step.value = 'source';
		toast.showError(error, i18n.baseText('mcpServers.picker.nodesLoadError'));
	} finally {
		if (isLatest()) loadingNodeTypes.value = false;
	}
}

function onSource(source: McpServerEventSource) {
	if (source === 'trigger') {
		step.value = 'pick';
		void loadNodeTypes();
		return;
	}
	step.value = source;
}

function onSelect(item: SlotToolConnectionItem) {
	if (item.kind !== 'node') return;
	const nodeType = nodeTypes.value.find(({ name: typeName }) => typeName === item.nodeTypeName);
	if (!nodeType) return;
	resetTrigger();
	initialNode.value = {
		id: nodeType.name,
		name: nodeType.displayName,
		type: nodeType.name,
		typeVersion: latestNodeTypeVersion(nodeType.version),
		position: [0, 0],
		parameters: {},
	};
	nodeName.value = nodeType.displayName;
	if (!nameEdited.value) name.value = defaultEventName(nodeType.name, takenNames.value);
	step.value = 'trigger';
}

function onBack() {
	if (step.value === 'trigger') {
		resetTrigger();
		step.value = 'pick';
		return;
	}
	latestNodeTypesFetch.invalidate();
	loadingNodeTypes.value = false;
	resetFields();
	step.value = 'source';
}

function onName(value: string) {
	name.value = value;
	nameEdited.value = true;
}

function toTriggerCredentials(credentials: NodeCredentials | undefined) {
	const entries = Object.entries(credentials ?? {}).flatMap(
		([type, credential]): Array<[string, TriggerCredential]> => {
			if (credential.__aiGatewayManaged) {
				return [[type, { id: null, name: credential.name, __aiGatewayManaged: true }]];
			}
			return credential.id ? [[type, { id: credential.id, name: credential.name }]] : [];
		},
	);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

async function add(body: Parameters<typeof addMcpServerEvent>[3]) {
	const current = session;
	try {
		const added = await addMcpServerEvent(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			body,
		);
		emit('added', added);
		if (current === session) open.value = false;
	} catch (error) {
		if (current === session) toast.showError(error, i18n.baseText('mcpServers.events.add.error'));
	} finally {
		if (current === session) {
			saving.value = false;
			addingBuiltin.value = null;
		}
	}
}

async function onAdd() {
	if (busy.value || !fieldsValid.value) return;
	const fields = {
		name: name.value.trim(),
		description: description.value.trim(),
		filters: fromFilterDrafts(filters.value),
	};
	if (step.value === 'workflow') {
		if (!parsedPayload.value.ok) return;
		saving.value = true;
		await add({ source: 'workflow', ...fields, payloadExample: parsedPayload.value.value });
		return;
	}
	if (step.value !== 'trigger') return;
	submitCount.value++;
	const node = settings.value?.getNode();
	if (!nodeValid.value || !node) return;
	saving.value = true;
	await add({
		source: 'trigger',
		...fields,
		node: {
			name: node.name,
			nodeType: node.type,
			nodeTypeVersion: node.typeVersion,
			nodeParameters: node.parameters,
			credentials: toTriggerCredentials(node.credentials),
		},
	});
}

async function onAddBuiltin(kind: McpServerBuiltinEventKind) {
	if (busy.value) return;
	addingBuiltin.value = kind;
	await add({ source: 'builtin', builtinKind: kind });
}
</script>

<template>
	<McpServerAddModal
		v-model:open="open"
		:step="step === 'pick' ? 'select' : 'configure'"
		:title="title"
		:items="items"
		:categories="['app-action']"
		:search-placeholder="i18n.baseText('mcpServers.events.add.pick.search')"
		:empty-message="i18n.baseText('mcpServers.events.add.pick.empty')"
		:loading="loadingNodeTypes"
		:busy="busy"
		:show-back="step !== 'source'"
		:show-footer="step === 'trigger' || step === 'workflow'"
		:trap-focus="!nestedDialogOpen"
		:stable-height="step !== 'trigger'"
		:connect-label="() => i18n.baseText('tools.connection.action.setup')"
		data-test-id="mcp-event-add-modal"
		@select="onSelect"
		@back="onBack"
	>
		<template v-if="step !== 'pick'" #titlePrefix>
			<span :class="$style.titleIcon" aria-hidden="true">
				<component
					:is="NodeTypeIcon"
					v-if="step === 'trigger' && NodeTypeIcon && selectedNodeType"
					:node-type="selectedNodeType"
					:size="24"
					circle
				/>
				<N8nIcon v-else :icon="titleIcon" :size="18" />
			</span>
		</template>

		<template #configure>
			<div ref="body" tabindex="-1" :class="$style.body">
				<div v-if="step === 'source'" :class="$style.sources" data-test-id="mcp-event-add-sources">
					<N8nText color="text-light">
						{{ i18n.baseText('mcpServers.events.add.source.intro') }}
					</N8nText>
					<!-- Raw button: N8nButton does not support a card with an icon tile, two lines of text, and a chevron. -->
					<button
						v-for="option in SOURCES"
						:key="option.source"
						type="button"
						:class="$style.source"
						:data-test-id="`mcp-event-add-source-${option.source}`"
						@click="onSource(option.source)"
					>
						<span :class="$style.sourceIcon" aria-hidden="true">
							<N8nIcon :icon="EVENT_SOURCE_ICONS[option.source]" :size="20" />
						</span>
						<span :class="$style.sourceText">
							<N8nText bold color="text-dark">{{ i18n.baseText(option.title) }}</N8nText>
							<N8nText size="small" color="text-light">{{ i18n.baseText(option.text) }}</N8nText>
						</span>
						<N8nIcon icon="chevron-right" :size="16" :class="$style.sourceChevron" />
					</button>
				</div>

				<div
					v-else-if="step === 'trigger' && initialNode"
					:class="$style.content"
					data-test-id="mcp-event-add-trigger"
				>
					<N8nText
						v-if="submitCount > 0 && !nodeValid"
						size="small"
						color="danger"
						role="alert"
						data-test-id="mcp-event-add-validation-error"
					>
						{{ i18n.baseText('mcpServers.events.add.fixFields') }}
					</N8nText>
					<section :class="$style.section">
						<N8nText tag="h3" bold color="text-dark">
							{{ i18n.baseText('mcpServers.events.add.section.event') }}
						</N8nText>
						<McpServerEventFields
							v-model:description="description"
							v-model:filters="filters"
							:name="name"
							show-name
							:name-error="nameError"
							:disabled="saving"
							@update:name="onName"
						/>
					</section>
					<section :class="$style.section">
						<div :class="$style.sectionHeading">
							<N8nText tag="h3" bold color="text-dark">
								{{ i18n.baseText('mcpServers.events.add.section.trigger') }}
							</N8nText>
							<N8nText tag="p" size="small" color="text-light">
								{{ i18n.baseText('mcpServers.events.add.section.trigger.hint') }}
							</N8nText>
						</div>
						<component
							:is="NodeToolSettings"
							v-if="NodeToolSettings"
							ref="settings"
							:initial-node="initialNode"
							:existing-tool-names="NO_NODE_NAMES"
							:project-id="projectId"
							@update:valid="nodeValid = $event"
							@update:node-name="nodeName = $event"
							@update:nested-dialog-open="nestedDialogOpen = $event"
							@update:restricted="restricted = $event"
						/>
					</section>
				</div>

				<div
					v-else-if="step === 'workflow'"
					:class="$style.content"
					data-test-id="mcp-event-add-workflow"
				>
					<N8nCallout theme="secondary" icon="send" data-test-id="mcp-event-add-workflow-hint">
						{{ i18n.baseText('mcpServers.events.add.workflow.hint') }}
					</N8nCallout>
					<McpServerEventFields
						v-model:description="description"
						v-model:filters="filters"
						v-model:payload="payload"
						:name="name"
						show-name
						show-payload
						:name-error="nameError"
						:disabled="saving"
						@update:name="onName"
					/>
				</div>

				<div
					v-else-if="step === 'builtin'"
					:class="$style.content"
					data-test-id="mcp-event-add-builtin"
				>
					<N8nText color="text-light">
						{{ i18n.baseText('mcpServers.events.add.builtin.intro') }}
					</N8nText>
					<div :class="$style.builtinList" role="list">
						<div
							v-for="event in builtinEvents"
							:key="event.kind"
							role="listitem"
							:class="[$style.builtin, { [$style.builtinAdded]: event.added }]"
							:data-test-id="`mcp-event-add-builtin-${event.kind}`"
						>
							<span :class="$style.sourceIcon" aria-hidden="true">
								<N8nIcon :icon="EVENT_SOURCE_ICONS.builtin" :size="20" />
							</span>
							<div :class="$style.sourceText">
								<N8nText bold color="text-dark" :class="$style.eventName">{{ event.name }}</N8nText>
								<N8nText size="small" color="text-light">{{ event.description }}</N8nText>
							</div>
							<N8nBadge v-if="event.added" variant="subtle" size="small">
								{{ i18n.baseText('mcpServers.events.add.builtin.added') }}
							</N8nBadge>
							<N8nButton
								v-else
								variant="outline"
								size="small"
								:label="i18n.baseText('mcpServers.picker.add')"
								:loading="addingBuiltin === event.kind"
								:disabled="busy"
								:aria-label="
									i18n.baseText('mcpServers.events.add.builtin.addNamed', {
										interpolate: { name: event.name },
									})
								"
								data-test-id="mcp-event-add-builtin-button"
								@click="onAddBuiltin(event.kind)"
							/>
						</div>
					</div>
				</div>
			</div>
		</template>

		<template v-if="step === 'trigger' || step === 'workflow'" #footerActions>
			<N8nButton
				variant="solid"
				:label="i18n.baseText('mcpServers.events.add.confirm')"
				:loading="saving"
				:disabled="!fieldsValid || nestedDialogOpen || restricted || busy"
				data-test-id="mcp-event-add-confirm"
				@click="onAdd"
			/>
		</template>
	</McpServerAddModal>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.body:focus {
	outline: none;
}

.titleIcon {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);

	& + & {
		padding-top: var(--spacing--md);
		border-top: var(--border);
	}
}

.sectionHeading {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.sources {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.source,
.builtin {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	width: 100%;
	padding: var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius--lg);
	background: var(--background--surface);
	text-align: start;
}

.source {
	font-family: inherit;
	cursor: pointer;
	transition:
		background-color var(--duration--snappy) var(--easing--ease-out),
		border-color var(--duration--snappy) var(--easing--ease-out);

	&:hover {
		background-color: var(--background--hover);
		border-color: var(--border-color--strong);

		.sourceChevron {
			color: var(--text-color);
		}
	}

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}
}

.sourceIcon {
	display: flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	width: var(--height--xl);
	height: var(--height--xl);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--subtle);
	color: var(--text-color);
}

.sourceText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	flex: 1;
	min-width: 0;
}

.sourceChevron {
	flex-shrink: 0;
	color: var(--text-color--subtler);
}

.builtinList {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.builtinAdded {
	background: var(--background--subtle);
}

.eventName {
	font-family: var(--font-family--monospace);
	overflow-wrap: anywhere;
}
</style>
