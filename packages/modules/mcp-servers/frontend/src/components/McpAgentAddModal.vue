<script setup lang="ts">
import {
	MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_TOOL_NAME_MAX_LENGTH,
	mcpServerToolNameFromTitle,
	mcpServerToolNameSchema,
	uniqueMcpServerToolName,
	type McpServerAgentToolCandidate,
	type McpServerToolDraftField,
	type McpServerToolDraftSource,
	type McpServerToolResponse,
} from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nInput,
	N8nInputLabel,
	N8nLink,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';
import type {
	SlotAgentConnectionItem,
	SlotToolConnectionItem,
	SlotToolsConnectionCreateAction,
} from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed, ref, useId, watch } from 'vue';

import { addAgentTool, draftAgentTool } from '../mcp-servers.api';
import McpServerAddModal from './McpServerAddModal.vue';
import McpServerToolDescriptionField from './McpServerToolDescriptionField.vue';
import McpServerToolGenerateButton from './McpServerToolGenerateButton.vue';

type AgentDraftField = Exclude<McpServerToolDraftField, 'inputDescription'>;

const props = defineProps<{
	projectId: string;
	serverId: string;
	candidates: McpServerAgentToolCandidate[];
	loading: boolean;
	canCreateAgent: boolean;
	canGenerate: boolean;
	existingToolNames: ReadonlySet<string>;
	agentHref: (agentId: string) => string | null;
	agentsListHref: string | null;
}>();

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	added: [tool: McpServerToolResponse];
}>();

const i18n = useI18n();
const toast = useToast();
const telemetry = useTelemetry();
const rootStore = useRootStore();
const nameErrorId = useId();

const selectedCandidate = ref<McpServerAgentToolCandidate | null>(null);
const nameInputRef = ref<InstanceType<typeof N8nInput> | null>(null);
const toolName = ref('');
const description = ref('');
const draftSource = ref<McpServerToolDraftSource>('defaults');
const drafting = ref(false);
const generating = ref<Set<AgentDraftField>>(new Set());
const adding = ref(false);
let setupSession = 0;

watch(open, (isOpen) => {
	if (isOpen) return;
	setupSession++;
	selectedCandidate.value = null;
	drafting.value = false;
	generating.value = new Set();
	adding.value = false;
});

function candidateRank(reason: McpServerAgentToolCandidate['reason']): number {
	if (reason === null) return 0;
	if (reason === 'not_published') return 1;
	if (reason === 'already_added') return 2;
	return 3;
}

const candidateById = computed(
	() => new Map(props.candidates.map((candidate) => [candidate.agentId, candidate])),
);

const pickerItems = computed<SlotAgentConnectionItem[]>(() =>
	[...props.candidates]
		.sort((a, b) => candidateRank(a.reason) - candidateRank(b.reason))
		.map((candidate) => ({
			id: `agent:${candidate.agentId}`,
			kind: 'agent',
			category: 'agents',
			agentId: candidate.agentId,
			title: candidate.name,
			description: candidate.description ?? undefined,
			status: candidate.reason === 'already_added' ? 'connected' : 'none',
			disabled: candidate.reason === 'needs_approval',
			disabledReason:
				candidate.reason === 'needs_approval'
					? i18n.baseText('mcpServers.picker.reason.needs_approval')
					: undefined,
		})),
);

const createAction = computed<SlotToolsConnectionCreateAction | undefined>(() =>
	props.canCreateAgent
		? {
				category: 'agents',
				label: i18n.baseText('projects.header.create.agent'),
				testId: 'mcp-agent-picker-create',
			}
		: undefined,
);

const step = computed<'select' | 'configure'>(() =>
	selectedCandidate.value ? 'configure' : 'select',
);
const modalTitle = computed(
	() => selectedCandidate.value?.name ?? i18n.baseText('mcpServers.tools.addAgent'),
);

const nameInvalid = computed(() => !mcpServerToolNameSchema.safeParse(toolName.value).success);
const nameTaken = computed(() => !nameInvalid.value && props.existingToolNames.has(toolName.value));
const addDisabled = computed(() => drafting.value || generating.value.size > 0 || adding.value);

function candidateForItem(item: SlotToolConnectionItem): McpServerAgentToolCandidate | undefined {
	if (item.kind !== 'agent') return undefined;
	return candidateById.value.get(item.agentId);
}

function rowReasonText(item: SlotToolConnectionItem): string | null {
	const reason = candidateForItem(item)?.reason;
	if (reason === 'not_published' || reason === 'needs_approval') {
		return i18n.baseText(`mcpServers.picker.reason.${reason}`);
	}
	return null;
}

function connectLabel(): string {
	return i18n.baseText('tools.connection.action.setup');
}

function connectAriaLabel(item: SlotToolConnectionItem): string {
	return i18n.baseText('mcpServers.picker.setupAriaLabel', {
		interpolate: { name: item.title },
	});
}

function connectedLabel(): string {
	return i18n.baseText('mcpServers.picker.reason.already_added');
}

function onNameInput(value: string) {
	toolName.value = value;
	draftSource.value = 'edited';
}

function onDescriptionInput(value: string) {
	description.value = value;
	draftSource.value = 'edited';
}

async function openSetup(candidate: McpServerAgentToolCandidate) {
	const session = ++setupSession;
	selectedCandidate.value = candidate;
	toolName.value = uniqueMcpServerToolName(
		mcpServerToolNameFromTitle(candidate.name),
		props.existingToolNames,
	);
	description.value = (candidate.description ?? '')
		.trim()
		.slice(0, MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH);
	draftSource.value = 'defaults';
	generating.value = new Set();

	if (!props.canGenerate) {
		drafting.value = false;
		return;
	}

	drafting.value = true;
	try {
		const drafted = await draftAgentTool(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			{
				agentId: candidate.agentId,
			},
		);
		if (session !== setupSession) return;
		if (drafted.status === 'drafted') {
			if (drafted.toolName !== undefined) toolName.value = drafted.toolName;
			if (drafted.description !== undefined) description.value = drafted.description;
			draftSource.value = 'ai';
		}
	} catch (error) {
		if (session !== setupSession) return;
		toast.showError(error, i18n.baseText('mcpServers.tools.draftError'));
	} finally {
		if (session === setupSession) drafting.value = false;
	}
}

function onSelect(item: SlotToolConnectionItem) {
	const candidate = candidateForItem(item);
	if (!candidate || candidate.reason === 'already_added' || candidate.reason === 'needs_approval') {
		return;
	}
	telemetry.track(
		TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_STARTED_ADDING_TOOL_TO_CUSTOM_MCP_SERVER,
		{ server_id: props.serverId, tool_kind: 'agent', method: 'setup' },
	);
	void openSetup(candidate);
}

function onCreateAgent() {
	if (props.agentsListHref) window.open(props.agentsListHref, '_blank', 'noopener,noreferrer');
}

async function onGenerate(field: AgentDraftField) {
	const candidate = selectedCandidate.value;
	if (!candidate || drafting.value || generating.value.has(field)) return;

	const session = setupSession;
	generating.value = new Set(generating.value).add(field);
	try {
		const drafted = await draftAgentTool(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			{
				agentId: candidate.agentId,
				field,
				current: { toolName: toolName.value, description: description.value },
			},
		);
		if (session !== setupSession) return;
		if (drafted.status === 'drafted') {
			if (field === 'toolName' && drafted.toolName !== undefined) {
				toolName.value = drafted.toolName;
			}
			if (field === 'description' && drafted.description !== undefined) {
				description.value = drafted.description;
			}
			if (draftSource.value === 'defaults') draftSource.value = 'ai';
		}
	} catch (error) {
		if (session !== setupSession) return;
		toast.showError(error, i18n.baseText('mcpServers.tools.draftError'));
	} finally {
		if (session === setupSession) {
			const after = new Set(generating.value);
			after.delete(field);
			generating.value = after;
		}
	}
}

function onBack() {
	setupSession++;
	selectedCandidate.value = null;
	drafting.value = false;
	generating.value = new Set();
}

async function onAdd() {
	const candidate = selectedCandidate.value;
	if (!candidate || addDisabled.value) return;
	if (nameInvalid.value || nameTaken.value) {
		nameInputRef.value?.focus();
		return;
	}

	adding.value = true;
	const session = setupSession;
	try {
		const added = await addAgentTool(rootStore.restApiContext, props.projectId, props.serverId, {
			agentId: candidate.agentId,
			toolName: toolName.value,
			description: description.value.trim(),
			draftSource: draftSource.value,
		});
		emit('added', added);
		if (session === setupSession) open.value = false;
	} catch (error) {
		if (session === setupSession) {
			toast.showError(error, i18n.baseText('mcpServers.tools.addError'));
		}
	} finally {
		if (session === setupSession) adding.value = false;
	}
}
</script>

<template>
	<McpServerAddModal
		v-model:open="open"
		:step="step"
		:title="modalTitle"
		:items="pickerItems"
		:categories="['agents']"
		:search-placeholder="i18n.baseText('agents.builder.subAgents.modal.search.placeholder')"
		:empty-message="i18n.baseText('mcpServers.picker.agentsEmpty')"
		:no-results-message="i18n.baseText('agents.builder.subAgents.modal.noResults.title')"
		:create-action="createAction"
		:loading="loading"
		:busy="adding"
		:show-back="Boolean(selectedCandidate)"
		:show-footer="Boolean(selectedCandidate)"
		:connect-label="connectLabel"
		:connect-aria-label="connectAriaLabel"
		:connected-label="connectedLabel"
		data-test-id="mcp-agent-picker"
		@select="onSelect"
		@create="onCreateAgent"
		@back="onBack"
	>
		<template #row-footer="{ item }">
			<div v-if="item.kind === 'agent' && rowReasonText(item)" :class="$style.reasonFooter">
				<N8nText
					size="small"
					color="text-light"
					:class="$style.reason"
					data-test-id="mcp-agent-picker-reason"
				>
					<N8nIcon icon="circle-alert" size="xsmall" />
					{{ rowReasonText(item) }}
				</N8nText>
				<N8nLink
					v-if="agentHref(item.agentId)"
					:to="agentHref(item.agentId)!"
					new-window
					size="small"
					data-test-id="mcp-agent-picker-open"
					@click.stop
				>
					{{ i18n.baseText('mcpServers.picker.openAgent') }}
					<N8nIcon icon="external-link" size="xsmall" />
				</N8nLink>
			</div>
		</template>

		<template #configure>
			<div v-if="selectedCandidate" :class="$style.setupBody" data-test-id="mcp-agent-add-step">
				<div :class="$style.sourceLine">
					<N8nText size="small" color="text-light">
						{{
							i18n.baseText('mcpServers.tools.row.fromAgentNamed', {
								interpolate: { name: selectedCandidate.name },
							})
						}}
					</N8nText>
					<N8nLink
						v-if="agentHref(selectedCandidate.agentId)"
						:to="agentHref(selectedCandidate.agentId)!"
						new-window
						size="small"
						data-test-id="mcp-agent-add-open-agent"
					>
						{{ i18n.baseText('mcpServers.picker.openAgent') }}
						<N8nIcon icon="external-link" size="xsmall" />
					</N8nLink>
				</div>

				<N8nCallout
					v-if="selectedCandidate.reason === 'not_published'"
					theme="warning"
					data-test-id="mcp-agent-add-unpublished-callout"
				>
					{{ i18n.baseText('mcpServers.tools.broken.callout.agent.not_published') }}
				</N8nCallout>

				<div
					v-if="drafting"
					role="status"
					:class="$style.drafting"
					data-test-id="mcp-agent-add-drafting"
				>
					<N8nSpinner size="small" />
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('mcpServers.tools.row.drafting') }}
					</N8nText>
				</div>

				<template v-else>
					<div>
						<N8nInputLabel
							:label="i18n.baseText('mcpServers.tools.row.toolName')"
							:bold="false"
							size="small"
						>
							<N8nInput
								ref="nameInputRef"
								:model-value="toolName"
								:class="$style.mono"
								:maxlength="MCP_SERVER_TOOL_NAME_MAX_LENGTH"
								:disabled="generating.has('toolName') || adding"
								:aria-invalid="nameInvalid || nameTaken ? 'true' : undefined"
								:aria-describedby="nameInvalid || nameTaken ? nameErrorId : undefined"
								data-test-id="mcp-agent-add-name-input"
								@update:model-value="onNameInput"
							>
								<template v-if="generating.has('toolName')" #suffix>
									<N8nSpinner size="small" />
								</template>
							</N8nInput>
						</N8nInputLabel>
						<div :class="$style.fieldFooter">
							<N8nText
								v-if="nameInvalid || nameTaken"
								:id="nameErrorId"
								tag="p"
								size="small"
								color="danger"
								data-test-id="mcp-agent-add-name-error"
							>
								{{
									i18n.baseText(
										nameInvalid
											? 'mcpServers.tools.row.toolNameInvalid'
											: 'mcpServers.tools.row.toolNameTaken',
									)
								}}
							</N8nText>
							<N8nText v-else tag="p" size="small" color="text-light">
								{{ i18n.baseText('mcpServers.tools.row.toolNameHint') }}
							</N8nText>
							<McpServerToolGenerateButton
								v-if="canGenerate"
								:disabled="generating.has('toolName') || adding"
								test-id="mcp-agent-add-generate-name"
								@click="onGenerate('toolName')"
							/>
						</div>
					</div>

					<McpServerToolDescriptionField
						:model-value="description"
						:disabled="adding"
						:generating="generating.has('description')"
						:can-generate="canGenerate"
						test-id-prefix="mcp-agent-add"
						@update:model-value="onDescriptionInput"
						@generate="onGenerate('description')"
					/>
				</template>
			</div>
		</template>

		<template v-if="selectedCandidate" #footerActions>
			<N8nButton
				variant="solid"
				:label="i18n.baseText('mcpServers.picker.add')"
				:loading="adding"
				:disabled="addDisabled"
				data-test-id="mcp-agent-add-confirm"
				data-attr="mcp-agent-add-confirm"
				@click="onAdd"
			/>
		</template>
	</McpServerAddModal>
</template>

<style lang="scss" module>
.reasonFooter {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--xs);
	padding-inline-start: calc(var(--spacing--xl) + var(--spacing--xs));
	padding-block-end: var(--spacing--4xs);
}

.reason {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.setupBody {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.sourceLine {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	flex-wrap: wrap;
}

.drafting {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.fieldFooter {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	margin-block-start: var(--spacing--4xs);
}

.mono :global(input) {
	font-family: var(--font-family--monospace);
}
</style>
