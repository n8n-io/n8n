<script setup lang="ts">
import {
	MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_TOOL_NAME_MAX_LENGTH,
	mcpServerToolNameFromTitle,
	mcpServerToolNameSchema,
	uniqueMcpServerToolName,
	type McpServerToolCandidate,
	type McpServerToolCandidateReason,
	type McpServerToolDraftField,
	type McpServerToolDraftSource,
	type McpServerToolResponse,
} from '@n8n/api-types';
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
import {
	capabilities,
	capabilityRegistry,
	type SlotToolConnectionItem,
	type SlotToolsConnectionCreateAction,
	type SlotWorkflowConnectionItem,
} from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, useId, watch } from 'vue';

import { addWorkflowTools, draftWorkflowTool } from '../mcp-servers.api';
import McpServerAddModal from './McpServerAddModal.vue';

// Two-step "Add workflow" modal matching the Agent Builder:
// Step 1 lists the project's workflows with search and an optional "Create workflow" row.
// Step 2 configures the tool name and description (with AI drafting) before adding.
const props = defineProps<{
	projectId: string;
	serverId: string;
	candidates: McpServerToolCandidate[];
	loading: boolean;
	canCreateWorkflow: boolean;
	canGenerate: boolean;
	existingToolNames: ReadonlySet<string>;
	/** The URL of a workflow (and optional trigger node), which opens in a new tab. */
	workflowHref: (workflowId: string, nodeId?: string) => string;
}>();

const open = defineModel<boolean>('open', { required: true });

const emit = defineEmits<{
	added: [tool: McpServerToolResponse];
	'workflow-created': [candidate: McpServerToolCandidate];
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const nameErrorId = useId();

const selectedCandidate = ref<McpServerToolCandidate | null>(null);
const toolName = ref('');
const description = ref('');
const draftSource = ref<McpServerToolDraftSource>('defaults');
const drafting = ref(false);
const generating = ref<Set<McpServerToolDraftField>>(new Set());
const creatingWorkflow = ref(false);
const adding = ref(false);
/** Monotonic token for step 2 async calls so Back or Close ignores stale responses. */
let setupSession = 0;

watch(open, (isOpen) => {
	if (isOpen) return;
	setupSession++;
	selectedCandidate.value = null;
	drafting.value = false;
	generating.value = new Set();
	adding.value = false;
});

function isBlockingReason(
	reason: McpServerToolCandidateReason | null,
): reason is Exclude<McpServerToolCandidateReason, 'not_published' | 'already_added'> {
	return reason !== null && reason !== 'not_published' && reason !== 'already_added';
}

function candidateRank(reason: McpServerToolCandidateReason | null): number {
	if (reason === null) return 0;
	if (reason === 'not_published') return 1;
	if (reason === 'already_added') return 2;
	return 3;
}

const candidateById = computed(
	() => new Map(props.candidates.map((candidate) => [candidate.workflowId, candidate])),
);

const pickerItems = computed<SlotWorkflowConnectionItem[]>(() =>
	[...props.candidates]
		.sort((a, b) => candidateRank(a.reason) - candidateRank(b.reason))
		.map((candidate) => {
			let blocked = false;
			let disabledReason: string | undefined;
			if (isBlockingReason(candidate.reason)) {
				blocked = true;
				disabledReason =
					candidate.reason === 'missing_trigger'
						? i18n.baseText('mcpServers.picker.reason.missing_trigger.tooltip')
						: i18n.baseText(`mcpServers.picker.reason.${candidate.reason}`);
			}
			return {
				id: `workflow:${candidate.workflowId}`,
				kind: 'workflow',
				category: 'workflows',
				workflowId: candidate.workflowId,
				title: candidate.name,
				description: candidate.description ?? undefined,
				status: candidate.reason === 'already_added' ? 'connected' : 'none',
				warning:
					candidate.reason === 'not_published'
						? i18n.baseText('mcpServers.picker.reason.not_published')
						: undefined,
				disabled: blocked,
				disabledReason,
			};
		}),
);

const createAction = computed<SlotToolsConnectionCreateAction | undefined>(() =>
	props.canCreateWorkflow
		? {
				category: 'workflows',
				label: i18n.baseText('generic.create.workflow'),
				testId: 'mcp-workflow-picker-create',
			}
		: undefined,
);

const step = computed<'select' | 'configure'>(() =>
	selectedCandidate.value ? 'configure' : 'select',
);
const modalTitle = computed(() =>
	selectedCandidate.value
		? selectedCandidate.value.name
		: i18n.baseText('mcpServers.tools.addWorkflow'),
);

const nameInvalid = computed(() => !mcpServerToolNameSchema.safeParse(toolName.value).success);
const nameTaken = computed(() => !nameInvalid.value && props.existingToolNames.has(toolName.value));
const addDisabled = computed(
	() =>
		drafting.value ||
		generating.value.size > 0 ||
		adding.value ||
		nameInvalid.value ||
		nameTaken.value,
);

function isGenerating(field: McpServerToolDraftField): boolean {
	return generating.value.has(field);
}

function candidateForItem(item: SlotToolConnectionItem): McpServerToolCandidate | undefined {
	if (item.kind !== 'workflow') return undefined;
	return candidateById.value.get(item.workflowId);
}

function blockingReasonText(item: SlotToolConnectionItem): string | null {
	const candidate = candidateForItem(item);
	if (!candidate || !isBlockingReason(candidate.reason)) return null;
	return i18n.baseText(`mcpServers.picker.reason.${candidate.reason}`);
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

async function openSetup(candidate: McpServerToolCandidate) {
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
		const drafted = await draftWorkflowTool(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			{ workflowId: candidate.workflowId },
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
	if (!candidate || candidate.reason === 'already_added' || isBlockingReason(candidate.reason)) {
		return;
	}
	void openSetup(candidate);
}

async function onCreateWorkflow() {
	if (!props.canCreateWorkflow || creatingWorkflow.value) return;
	const createSubworkflow = capabilityRegistry.tryUse(capabilities.createSampleSubworkflow);
	if (!createSubworkflow) return;

	creatingWorkflow.value = true;
	const session = setupSession;
	try {
		const created = await createSubworkflow({
			projectId: props.projectId,
			existingNames: props.candidates.map((candidate) => candidate.name),
		});
		const candidate: McpServerToolCandidate = {
			workflowId: created.id,
			name: created.name,
			description: null,
			reason: 'not_published',
		};
		emit('workflow-created', candidate);
		window.open(
			props.workflowHref(created.id, created.triggerNodeId),
			'_blank',
			'noopener,noreferrer',
		);
		if (open.value && session === setupSession) {
			void openSetup(candidate);
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('agents.tools.workflow.createFailed.title'), {
			message: i18n.baseText('agents.tools.workflow.createFailed.message'),
		});
	} finally {
		creatingWorkflow.value = false;
	}
}

async function onGenerate(field: McpServerToolDraftField) {
	const candidate = selectedCandidate.value;
	if (!candidate || drafting.value || generating.value.has(field)) return;

	const session = setupSession;
	const next = new Set(generating.value);
	next.add(field);
	generating.value = next;
	try {
		const drafted = await draftWorkflowTool(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			{
				workflowId: candidate.workflowId,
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

	adding.value = true;
	const session = setupSession;
	try {
		const [added] = await addWorkflowTools(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			[candidate.workflowId],
			{
				toolName: toolName.value,
				description: description.value.trim(),
				draftSource: draftSource.value,
			},
		);
		if (added) emit('added', added);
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
		:categories="['workflows']"
		:search-placeholder="i18n.baseText('agents.tools.workflow.search.placeholder')"
		:empty-message="i18n.baseText('agents.tools.workflow.empty.title')"
		:no-results-message="i18n.baseText('agents.tools.workflow.empty.noResults')"
		:create-action="createAction"
		:create-action-loading="creatingWorkflow"
		:loading="loading"
		:busy="creatingWorkflow || adding"
		:show-back="Boolean(selectedCandidate)"
		:show-footer="Boolean(selectedCandidate)"
		:connect-label="connectLabel"
		:connect-aria-label="connectAriaLabel"
		:connected-label="connectedLabel"
		data-test-id="mcp-workflow-picker"
		@select="onSelect"
		@create="onCreateWorkflow"
		@back="onBack"
	>
		<template #row-footer="{ item }">
			<div v-if="item.kind === 'workflow' && blockingReasonText(item)" :class="$style.reasonFooter">
				<N8nText
					size="small"
					color="text-light"
					:class="$style.reason"
					data-test-id="mcp-workflow-picker-reason"
				>
					<N8nIcon icon="circle-alert" size="xsmall" />
					{{ blockingReasonText(item) }}
				</N8nText>
				<N8nLink
					:to="workflowHref(item.workflowId)"
					new-window
					size="small"
					data-test-id="mcp-workflow-picker-open"
					@click.stop
				>
					{{ i18n.baseText('mcpServers.picker.openWorkflow') }}
					<N8nIcon icon="external-link" size="xsmall" />
				</N8nLink>
			</div>
		</template>

		<template #configure>
			<div v-if="selectedCandidate" :class="$style.setupBody" data-test-id="mcp-workflow-add-step">
				<div :class="$style.sourceLine">
					<N8nText size="small" color="text-light">
						{{
							i18n.baseText('mcpServers.tools.row.fromWorkflowNamed', {
								interpolate: { name: selectedCandidate.name },
							})
						}}
					</N8nText>
					<N8nLink
						:to="workflowHref(selectedCandidate.workflowId)"
						new-window
						size="small"
						data-test-id="mcp-workflow-add-open-workflow"
					>
						{{ i18n.baseText('mcpServers.picker.openWorkflow') }}
						<N8nIcon icon="external-link" size="xsmall" />
					</N8nLink>
				</div>

				<N8nCallout
					v-if="selectedCandidate.reason === 'not_published'"
					theme="warning"
					data-test-id="mcp-workflow-add-unpublished-callout"
				>
					{{ i18n.baseText('mcpServers.tools.broken.callout.not_published') }}
				</N8nCallout>

				<div
					v-if="drafting"
					role="status"
					:class="$style.drafting"
					data-test-id="mcp-workflow-add-drafting"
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
								:model-value="toolName"
								:class="$style.mono"
								:maxlength="MCP_SERVER_TOOL_NAME_MAX_LENGTH"
								:disabled="isGenerating('toolName') || adding"
								:aria-invalid="nameInvalid || nameTaken || undefined"
								:aria-describedby="nameInvalid || nameTaken ? nameErrorId : undefined"
								data-test-id="mcp-workflow-add-name-input"
								@update:model-value="onNameInput"
							>
								<template v-if="isGenerating('toolName')" #suffix>
									<N8nSpinner size="small" data-test-id="mcp-workflow-add-generating-name" />
								</template>
							</N8nInput>
						</N8nInputLabel>
						<div :class="$style.fieldFooter">
							<N8nText
								v-if="nameInvalid"
								:id="nameErrorId"
								tag="p"
								size="small"
								color="danger"
								data-test-id="mcp-workflow-add-name-error"
							>
								{{ i18n.baseText('mcpServers.tools.row.toolNameInvalid') }}
							</N8nText>
							<N8nText
								v-else-if="nameTaken"
								:id="nameErrorId"
								tag="p"
								size="small"
								color="danger"
								data-test-id="mcp-workflow-add-name-error"
							>
								{{ i18n.baseText('mcpServers.tools.row.toolNameTaken') }}
							</N8nText>
							<N8nText v-else tag="p" size="small" color="text-light">
								{{ i18n.baseText('mcpServers.tools.row.toolNameHint') }}
							</N8nText>
							<N8nButton
								v-if="canGenerate"
								variant="ghost"
								size="xsmall"
								:label="i18n.baseText('mcpServers.tools.row.generate')"
								:disabled="isGenerating('toolName') || adding"
								:class="$style.generate"
								data-test-id="mcp-workflow-add-generate-name"
								data-attr="mcp-workflow-add-generate-name"
								@click="onGenerate('toolName')"
							/>
						</div>
					</div>

					<div>
						<N8nInputLabel
							:label="i18n.baseText('mcpServers.tools.row.description')"
							:bold="false"
							size="small"
						>
							<N8nInput
								:model-value="description"
								type="textarea"
								:rows="3"
								:disabled="isGenerating('description') || adding"
								:maxlength="MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH"
								:class="$style.resizable"
								data-test-id="mcp-workflow-add-description-input"
								@update:model-value="onDescriptionInput"
							>
								<template v-if="isGenerating('description')" #suffix>
									<N8nSpinner
										size="small"
										:class="$style.textareaSpinner"
										data-test-id="mcp-workflow-add-generating-description"
									/>
								</template>
							</N8nInput>
						</N8nInputLabel>
						<div :class="$style.fieldFooter">
							<N8nText tag="p" size="small" color="text-light">
								{{ i18n.baseText('mcpServers.tools.row.descriptionHint') }}
							</N8nText>
							<N8nButton
								v-if="canGenerate"
								variant="ghost"
								size="xsmall"
								:label="i18n.baseText('mcpServers.tools.row.generate')"
								:disabled="isGenerating('description') || adding"
								:class="$style.generate"
								data-test-id="mcp-workflow-add-generate-description"
								data-attr="mcp-workflow-add-generate-description"
								@click="onGenerate('description')"
							/>
						</div>
					</div>
				</template>
			</div>
		</template>

		<template v-if="selectedCandidate" #footerActions>
			<N8nButton
				variant="solid"
				:label="i18n.baseText('mcpServers.picker.add')"
				:loading="adding"
				:disabled="addDisabled"
				data-test-id="mcp-workflow-add-confirm"
				data-attr="mcp-workflow-add-confirm"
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
	padding-bottom: var(--spacing--4xs);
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
	margin-top: var(--spacing--4xs);

	.generate {
		--button--color: var(--text-color--subtle);
		--button--color--background-hover: transparent;
		--button--color--background-active: transparent;
		--button--padding: 0;
		flex: none;
		font-style: italic;
		font-weight: var(--font-weight--regular);

		&:hover:not(:disabled) {
			--button--color: var(--text-color);
		}
	}
}

.textareaSpinner {
	margin: var(--spacing--xs) var(--spacing--xs) 0 0;
}

.mono :global(input) {
	font-family: var(--font-family--monospace);
}

.resizable :global(textarea) {
	resize: vertical;
}
</style>
