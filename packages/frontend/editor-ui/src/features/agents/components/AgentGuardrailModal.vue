<script setup lang="ts">
import { TOOL_GUARDRAIL_PII_ENTITIES } from '@n8n/api-types';
import type {
	AgentHitlConfiguration,
	AgentToolGuardrailConfig,
	AgentToolGuardrailKind,
	AgentToolGuardrailToolRef,
	ToolGuardrailPiiEntity,
	ToolGuardrailResponse,
} from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nDropdownMenu,
	N8nIcon,
	N8nInput,
	N8nInputNumber,
	N8nSegmentControl,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { computed, nextTick, ref, watch } from 'vue';

import type { AgentJsonToolRef } from '../types';
import {
	guardrailAllowedResponses,
	guardrailAllowedStages,
	guardrailDefaultResponse,
	guardrailDefaultStages,
	guardrailKindLabelKey,
	guardrailResponseLabelKey,
	guardrailStageOptions,
	type GuardrailStage,
	type GuardrailTarget,
	piiEntityLabelKey,
	slugifyGuardrailId,
	TOOL_GUARDRAIL_KINDS,
} from '../utils/guardrails';
import type { AgentHitlContext } from './agent-hitl.types';
import type { ApprovalDestination } from '../utils/approvalDestination';
import AgentModal from './modals/AgentModal.vue';
import AgentApprovalDestinationMenu from './AgentApprovalDestinationMenu.vue';
import AgentTagInput from './AgentTagInput.vue';
import AgentWorkflowPicker from './AgentWorkflowPicker.vue';
import { useAgentToolTelemetry } from '../composables/useAgentToolTelemetry';

const props = withDefaults(
	defineProps<{
		open: boolean;
		/** Where this guardrail runs: around a tool call or the model call. */
		target?: GuardrailTarget;
		/** The saved entry in edit mode. Absent in create mode. */
		guardrail?: AgentToolGuardrailConfig | null;
		/** Preselected kind in create mode. */
		kind?: AgentToolGuardrailKind;
		/** The agent's configured tools, for the "Which tools" picker. */
		tools?: AgentJsonToolRef[];
		/** The agent's human-review configurations, for the approval response target. */
		approvalConfigurations?: AgentHitlConfiguration[];
		/** Write access to the agent's configurations, so an empty picker can add a reviewer. */
		approvalContext?: AgentHitlContext;
		/** The agent's project: the check workflow picker lists its workflows. */
		projectId?: string;
		/** The agent that owns the guardrail, for telemetry. */
		agentId?: string;
		/** Ids of guardrails that already exist, so a create cannot duplicate one. */
		existingIds?: string[];
		disabled?: boolean;
	}>(),
	{
		target: 'tool',
		guardrail: null,
		kind: 'keywords',
		tools: () => [],
		approvalConfigurations: () => [],
		approvalContext: undefined,
		projectId: undefined,
		agentId: undefined,
		disabled: false,
	},
);

const emit = defineEmits<{
	'update:open': [value: boolean];
	save: [guardrail: AgentToolGuardrailConfig, target: GuardrailTarget];
	remove: [];
}>();

const i18n = useI18n();
const toolTelemetry = useAgentToolTelemetry(() => props.agentId);

const isEditing = computed(() => props.guardrail !== null);

/**
 * Where this guardrail runs. Initialized from the prop on open; a create-mode
 * toggle lets the builder switch between tool calls and the model call. An
 * edit keeps the target fixed — moving a guardrail between arrays is not
 * supported.
 */
const selectedTarget = ref<GuardrailTarget>('tool');

const name = ref('');
const selectedKind = ref<AgentToolGuardrailKind>('keywords');
const keywords = ref<string[]>([]);
const piiType = ref<'all' | 'selected'>('all');
const piiEntities = ref<ToolGuardrailPiiEntity[]>([]);
const permissiveness = ref<'strict' | 'balanced' | 'permissive'>('balanced');
const allowedUrls = ref<string[]>([]);
const allowedSchemes = ref<string[]>(['https']);
const blockUserinfo = ref(true);
const allowSubdomains = ref(false);
const prompt = ref('');
const threshold = ref<number | undefined>();
const response = ref<ToolGuardrailResponse>('block');
/** The loaded entry stored its response, so an unchanged save keeps writing it. */
const responseStored = ref(false);
/** Undefined is the kind's default stage: the saved config carries no `stage`. */
const stage = ref<GuardrailStage | undefined>();
const approvalConfigurationId = ref('');
const checkWorkflowId = ref('');
const toolScope = ref<'all' | 'selected'>('all');
const selectedToolKeys = ref<string[]>([]);
/** Save validates on submit; errors appear only after a failed attempt. */
const submitted = ref(false);

/** True while the form is loaded from the entry, so a kind change does not wipe it. */
let initializing = false;

function resetKindFields() {
	keywords.value = [];
	piiType.value = 'all';
	piiEntities.value = [];
	permissiveness.value = 'balanced';
	allowedUrls.value = [];
	allowedSchemes.value = ['https'];
	blockUserinfo.value = true;
	allowSubdomains.value = false;
	prompt.value = '';
	threshold.value = undefined;
	// The new kind presets its own default response and drops the old target.
	response.value = guardrailDefaultResponse(selectedKind.value);
	responseStored.value = false;
	stage.value = undefined;
	approvalConfigurationId.value = '';
	checkWorkflowId.value = '';
}

function toolRefKey(ref: AgentToolGuardrailToolRef): string {
	return ref.type === 'workflow' ? `workflow:${ref.workflowId}` : `node:${ref.name}`;
}

watch(
	() => props.open,
	(open) => {
		if (!open) return;
		initializing = true;
		submitted.value = false;
		selectedTarget.value = props.target;
		const guardrail = props.guardrail;
		name.value = guardrail?.name ?? '';
		selectedKind.value = guardrail?.kind ?? props.kind;
		resetKindFields();
		if (guardrail) {
			switch (guardrail.kind) {
				case 'keywords':
					keywords.value = [...guardrail.keywords];
					break;
				case 'pii':
					piiType.value = guardrail.type;
					piiEntities.value = guardrail.type === 'selected' ? [...(guardrail.entities ?? [])] : [];
					break;
				case 'secretKeys':
					permissiveness.value = guardrail.permissiveness;
					break;
				case 'urls':
					allowedUrls.value = [...(guardrail.allowedUrls ?? [])];
					allowedSchemes.value = [...(guardrail.allowedSchemes ?? ['https'])];
					blockUserinfo.value = guardrail.blockUserinfo ?? true;
					allowSubdomains.value = guardrail.allowSubdomains ?? false;
					break;
				case 'workflow':
					checkWorkflowId.value = guardrail.workflowId;
					break;
				default:
					// The model-based kinds: jailbreak, nsfw, topicalAlignment.
					prompt.value = guardrail.prompt ?? '';
					threshold.value = guardrail.threshold;
			}
		}
		response.value = guardrail?.response ?? guardrailDefaultResponse(selectedKind.value);
		responseStored.value = guardrail?.response !== undefined;
		stage.value = guardrail?.stage;
		approvalConfigurationId.value = guardrail?.approvalConfigurationId ?? '';
		toolScope.value = guardrail?.tools ? 'selected' : 'all';
		selectedToolKeys.value = (guardrail?.tools ?? []).map(toolRefKey);
		// The kind watcher runs as a queued job after this one; clearing the
		// flag only after that tick keeps a loaded entry's fields intact.
		nextTick(() => {
			initializing = false;
		});
	},
	{ immediate: true },
);

/** A kind switch drops the previous kind's options; shared fields stay. */
watch(selectedKind, () => {
	if (!initializing) resetKindFields();
});

type ToolOption = { key: string; ref: AgentToolGuardrailToolRef; label: string };

/** Workflow tools without a stable id cannot be referenced, so the picker skips them. */
const toolOptions = computed<ToolOption[]>(() =>
	props.tools.flatMap<ToolOption>((tool) => {
		if (tool.type === 'node') {
			return [
				{ key: `node:${tool.name}`, ref: { type: 'node', name: tool.name }, label: tool.name },
			];
		}
		if (tool.type === 'workflow' && tool.workflowId) {
			return [
				{
					key: `workflow:${tool.workflowId}`,
					ref: { type: 'workflow', workflowId: tool.workflowId },
					label: tool.name ?? tool.workflow,
				},
			];
		}
		return [];
	}),
);

const selectedTools = computed<AgentToolGuardrailToolRef[]>(() =>
	selectedToolKeys.value.flatMap((key) => {
		const option = toolOptions.value.find((candidate) => candidate.key === key);
		return option ? [option.ref] : [];
	}),
);

const kindOptions = computed(() =>
	TOOL_GUARDRAIL_KINDS.map((value) => ({
		value,
		label: i18n.baseText(guardrailKindLabelKey(value)),
	})),
);

/** Dropdown-menu items for the guardrail type, with the current kind checked. */
const kindMenuItems = computed(() =>
	kindOptions.value.map(({ value, label }) => ({
		id: value,
		label,
		checked: value === selectedKind.value,
		testId: `agent-guardrail-type-option-${value}`,
	})),
);

const selectedKindLabel = computed(() => i18n.baseText(guardrailKindLabelKey(selectedKind.value)));

function onKindMenuSelect(kind: string) {
	selectedKind.value = kind as AgentToolGuardrailKind;
}

const permissivenessOptions = computed(() =>
	(['strict', 'balanced', 'permissive'] as const).map((value) => ({
		value,
		label: i18n.baseText(`agents.builder.guardrails.secretKeys.${value}` as BaseTextKey),
	})),
);

const responseOptions = computed(() =>
	guardrailAllowedResponses(selectedKind.value).map((value) => ({
		value,
		label: i18n.baseText(guardrailResponseLabelKey(value)),
	})),
);

const stageOptions = computed(() =>
	guardrailStageOptions(selectedKind.value, selectedTarget.value).map(({ value, labelKey }) => ({
		value,
		label: i18n.baseText(labelKey),
	})),
);

/** A saved stage that equals the kind default shows as the default option. */
const stageSelectValue = computed(() => {
	const defaults = guardrailDefaultStages(selectedKind.value, selectedTarget.value);
	if (stage.value === undefined) return 'default';
	return defaults.length === 1 && defaults[0] === stage.value ? 'default' : stage.value;
});

function onStageSelect(value: string) {
	stage.value = value === 'default' ? undefined : value === 'after' ? 'after' : 'before';
}

/** An older or hand-edited config can carry a stage or response that the kind does not allow. */
const stageInvalid = computed(
	() =>
		stage.value !== undefined &&
		!guardrailAllowedStages(selectedKind.value, selectedTarget.value).includes(stage.value),
);
const responseInvalid = computed(
	() => !guardrailAllowedResponses(selectedKind.value).some((value) => value === response.value),
);
const showStageSelect = computed(() => stageOptions.value.length > 1 || stageInvalid.value);

// Channel destinations have no notify-only delivery yet, so a channel approval
// would never route; the picker offers workflow destinations only.
const approvalConfigurationOptions = computed(() =>
	props.approvalConfigurations
		.filter((configuration) => configuration.method === 'workflow')
		.map((configuration) => ({
			value: configuration.id,
			label: configuration.name,
		})),
);

/**
 * Saves a picked approval destination into the agent's configurations and
 * selects it for this guardrail — one step, so an empty picker is never a
 * dead end. The configuration list derives from the agent config, so the
 * picker shows the new entry on the next render.
 */
function addApprovalConfiguration(destination: ApprovalDestination) {
	if (!props.approvalContext || props.disabled) return;
	// A guardrail review must route to a workflow: a channel destination can
	// neither block, redact, nor notify. The menu offers workflows only; the
	// guard keeps a stale channel destination from slipping through.
	if (destination.method !== 'workflow') return;
	const configuration = { ...destination, id: generateNanoId() };
	props.approvalContext.saveConfiguration(configuration);
	approvalConfigurationId.value = configuration.id;
}

const piiEntityOptions = computed(() =>
	TOOL_GUARDRAIL_PII_ENTITIES.map((value: ToolGuardrailPiiEntity) => ({
		value,
		label: i18n.baseText(piiEntityLabelKey(value)),
	})),
);

/** Light client checks; the backend schema stays the authority on save. */
const canSave = computed(() => {
	if (stageInvalid.value || responseInvalid.value) return false;
	if (
		selectedTarget.value === 'tool' &&
		toolScope.value === 'selected' &&
		selectedTools.value.length === 0
	)
		return false;
	if (selectedKind.value === 'keywords' && keywords.value.length === 0) return false;
	if (selectedKind.value === 'pii' && !(piiType.value === 'all' || piiEntities.value.length > 0))
		return false;
	if (selectedKind.value === 'workflow' && checkWorkflowId.value.trim().length === 0) return false;
	// The approval response routes through one of the agent's configurations.
	if (response.value === 'approval' && approvalConfigurationId.value.length === 0) return false;
	if (threshold.value !== undefined && (threshold.value < 0 || threshold.value > 1)) return false;
	return true;
});

/**
 * Errors appear only after a submit attempt; the failing fields are marked
 * and focused in order.
 */
const keywordsError = computed(
	() => submitted.value && selectedKind.value === 'keywords' && keywords.value.length === 0,
);
const entitiesError = computed(
	() =>
		submitted.value &&
		selectedKind.value === 'pii' &&
		piiType.value === 'selected' &&
		piiEntities.value.length === 0,
);
const checkWorkflowError = computed(
	() => submitted.value && selectedKind.value === 'workflow' && checkWorkflowId.value.trim() === '',
);
const thresholdError = computed(
	() =>
		submitted.value &&
		threshold.value !== undefined &&
		(threshold.value < 0 || threshold.value > 1),
);
const approvalTargetError = computed(
	() =>
		submitted.value && response.value === 'approval' && approvalConfigurationId.value.length === 0,
);
const toolsError = computed(
	() =>
		selectedTarget.value === 'tool' &&
		submitted.value &&
		toolScope.value === 'selected' &&
		selectedTools.value.length === 0,
);

/** Focus the first failing control, in field order. */
function focusFirstInvalid(): boolean {
	const testId = keywordsError.value
		? 'agent-guardrail-keywords'
		: entitiesError.value
			? 'agent-guardrail-pii-entities'
			: checkWorkflowError.value
				? 'agent-guardrail-check-workflow'
				: thresholdError.value
					? 'agent-guardrail-threshold'
					: approvalTargetError.value
						? 'agent-guardrail-approval-configuration'
						: toolsError.value
							? 'agent-guardrail-tools-picker'
							: stageInvalid.value
								? 'agent-guardrail-stage'
								: responseInvalid.value
									? 'agent-guardrail-response'
									: undefined;
	if (!testId) return false;
	const root = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
	if (!root) return false;
	(root.querySelector('input') ?? root).focus();
	return true;
}

/**
 * The response field, narrowed to the kind the config carries: the picker only
 * offers the kind's allowed responses, so the cast is a narrowing, not a guess.
 * A kept default writes nothing, unless the loaded entry stored it.
 */
function responseField<K extends AgentToolGuardrailKind>(kind: K) {
	const allowed = guardrailAllowedResponses(kind);
	if (!responseStored.value && response.value === guardrailDefaultResponse(kind)) return {};
	return { response: response.value as (typeof allowed)[number] };
}

function buildConfig(): AgentToolGuardrailConfig {
	// The id is stable across edits; a create derives it from the name.
	// A kept default writes no `stage`, so the kind's preset scope applies and
	// a later change of the preset reaches this guardrail. An edit keeps a
	// saved stage until the builder changes it: dropping it would silently
	// broaden or narrow the guardrail's enforcement.
	const shared = {
		id:
			props.guardrail?.id ?? slugifyGuardrailId(name.value, selectedKind.value, props.existingIds),
		...(stage.value ? { stage: stage.value } : {}),
		...(name.value.trim() ? { name: name.value.trim() } : {}),
		...(response.value === 'approval' && approvalConfigurationId.value
			? { approvalConfigurationId: approvalConfigurationId.value }
			: {}),
		// A model guardrail has no tool selection; the array membership puts it
		// in `guardrails.main` instead of `guardrails.tools`.
		...(selectedTarget.value === 'tool' && toolScope.value === 'selected'
			? { tools: selectedTools.value }
			: {}),
	};

	switch (selectedKind.value) {
		case 'keywords':
			return {
				kind: 'keywords',
				...responseField('keywords'),
				...shared,
				keywords: keywords.value,
			};
		case 'pii':
			return {
				kind: 'pii',
				...responseField('pii'),
				...shared,
				type: piiType.value,
				...(piiType.value === 'selected' ? { entities: piiEntities.value } : {}),
			};
		case 'secretKeys':
			return {
				kind: 'secretKeys',
				...responseField('secretKeys'),
				...shared,
				permissiveness: permissiveness.value,
			};
		case 'urls':
			return {
				kind: 'urls',
				...responseField('urls'),
				...shared,
				...(allowedUrls.value.length > 0 ? { allowedUrls: allowedUrls.value } : {}),
				...(allowedSchemes.value.length > 0 ? { allowedSchemes: allowedSchemes.value } : {}),
				blockUserinfo: blockUserinfo.value,
				allowSubdomains: allowSubdomains.value,
			};
		case 'workflow':
			return {
				kind: 'workflow',
				...responseField('workflow'),
				...shared,
				workflowId: checkWorkflowId.value.trim(),
			};
		default:
			// The model-based kinds: jailbreak, nsfw, topicalAlignment.
			return {
				kind: selectedKind.value,
				...responseField('jailbreak'),
				...shared,
				...(prompt.value.trim() ? { prompt: prompt.value.trim() } : {}),
				...(threshold.value !== undefined ? { threshold: threshold.value } : {}),
			};
	}
}

function onSave() {
	submitted.value = true;
	if (!canSave.value) {
		focusFirstInvalid();
		return;
	}
	emit('save', buildConfig(), selectedTarget.value);
	emit('update:open', false);
}

function onRemove() {
	emit('remove');
	emit('update:open', false);
}
</script>

<template>
	<AgentModal
		:open="open"
		size="medium"
		:title="name"
		:title-placeholder="i18n.baseText('agents.builder.guardrails.name.placeholder')"
		:editable-title="!disabled"
		data-testid="agent-guardrail-modal"
		@update:open="emit('update:open', $event)"
		@update:title="name = $event"
	>
		<div :class="$style.content">
			<div :class="$style.kindCard" data-testid="agent-guardrail-config-group">
				<div :class="$style.kindHeader">
					<div :class="$style.field" data-testid="agent-guardrail-type-field">
						<div :class="$style.inlineRow">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.type.label') }}
							</N8nText>
							<N8nDropdownMenu
								:items="kindMenuItems"
								:disabled="disabled"
								placement="bottom-end"
								data-testid="agent-guardrail-type-menu"
								@select="onKindMenuSelect"
							>
								<template #trigger>
									<N8nButton
										variant="outline"
										size="small"
										:disabled="disabled"
										:class="$style.typeTrigger"
										data-testid="agent-guardrail-type"
									>
										<span :class="$style.typeTriggerLabel">{{ selectedKindLabel }}</span>
										<N8nIcon icon="chevron-down" size="small" color="text-light" />
									</N8nButton>
								</template>
							</N8nDropdownMenu>
						</div>
					</div>

					<!-- In create mode, the builder picks where this guardrail runs. -->
					<div v-if="!isEditing" :class="$style.field" data-testid="agent-guardrail-target-field">
						<N8nText size="medium" bold>
							{{ i18n.baseText('agents.builder.guardrails.target.label') }}
						</N8nText>
						<div :class="$style.targetToggle">
							<button
								type="button"
								:class="[
									$style.targetOption,
									selectedTarget === 'tool' && $style.targetOptionActive,
								]"
								:disabled="disabled"
								data-testid="agent-guardrail-target-tool"
								@click="selectedTarget = 'tool'"
							>
								{{ i18n.baseText('agents.builder.guardrails.target.tool') }}
							</button>
							<button
								type="button"
								:class="[
									$style.targetOption,
									selectedTarget === 'model' && $style.targetOptionActive,
								]"
								:disabled="disabled"
								data-testid="agent-guardrail-target-model"
								@click="selectedTarget = 'model'"
							>
								{{ i18n.baseText('agents.builder.guardrails.target.model') }}
							</button>
						</div>
					</div>
				</div>

				<div :class="$style.divider" aria-hidden="true" />

				<div :class="$style.kindOptions" data-testid="agent-guardrail-kind-options">
					<template v-if="selectedKind === 'keywords'">
						<div :class="$style.field">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.keywords.label') }}
								<N8nText color="primary" bold size="small">*</N8nText>
							</N8nText>
							<AgentTagInput
								v-model="keywords"
								:placeholder="i18n.baseText('agents.builder.guardrails.keywords.placeholder')"
								:disabled="disabled"
								:aria-invalid="keywordsError"
								:aria-describedby="keywordsError ? 'agent-guardrail-keywords-error' : undefined"
								test-id="agent-guardrail-keywords"
							/>
							<N8nText
								v-if="keywords.length === 0"
								id="agent-guardrail-keywords-error"
								size="small"
								:color="keywordsError ? 'danger' : undefined"
								:class="$style.hint"
							>
								{{ i18n.baseText('agents.builder.guardrails.keywords.hint') }}
							</N8nText>
						</div>
					</template>

					<template v-else-if="selectedKind === 'pii'">
						<div :class="$style.field">
							<div :class="$style.switchRow">
								<N8nText size="medium" bold>
									{{ i18n.baseText('agents.builder.guardrails.pii.label') }}
								</N8nText>
								<!-- On, every entity is covered. Off narrows to the picked list below. -->
								<div :class="$style.allToggle">
									<N8nText size="small">
										{{ i18n.baseText('agents.builder.guardrails.pii.all') }}
									</N8nText>
									<N8nSwitch
										:model-value="piiType === 'all'"
										:disabled="disabled"
										size="small"
										:aria-label="i18n.baseText('agents.builder.guardrails.pii.all')"
										data-testid="agent-guardrail-pii-all"
										@update:model-value="piiType = $event ? 'all' : 'selected'"
									/>
								</div>
							</div>
						</div>
						<div v-if="piiType === 'selected'" :class="$style.field">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.pii.entities') }}
								<N8nText color="primary" bold size="small">*</N8nText>
							</N8nText>
							<N8nSelect
								:model-value="piiEntities"
								multiple
								size="small"
								:disabled="disabled"
								:class="$style.tagSelect"
								:aria-invalid="entitiesError"
								:aria-describedby="entitiesError ? 'agent-guardrail-entities-error' : undefined"
								data-testid="agent-guardrail-pii-entities"
								@update:model-value="piiEntities = $event"
							>
								<N8nOption
									v-for="option in piiEntityOptions"
									:key="option.value"
									:value="option.value"
									:label="option.label"
								/>
							</N8nSelect>
							<N8nText
								v-if="entitiesError"
								id="agent-guardrail-entities-error"
								size="small"
								color="danger"
								:class="$style.hint"
							>
								{{ i18n.baseText('agents.builder.guardrails.validation.entities') }}
							</N8nText>
						</div>
					</template>

					<template v-else-if="selectedKind === 'secretKeys'">
						<div :class="$style.field">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.secretKeys.label') }}
							</N8nText>
							<N8nSegmentControl
								:model-value="permissiveness"
								:options="permissivenessOptions"
								:disabled="disabled"
								data-testid="agent-guardrail-permissiveness"
								@update:model-value="permissiveness = $event"
							/>
						</div>
					</template>

					<template v-else-if="selectedKind === 'urls'">
						<div :class="$style.field">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.urls.allowedUrls.label') }}
							</N8nText>
							<AgentTagInput
								v-model="allowedUrls"
								:placeholder="
									i18n.baseText('agents.builder.guardrails.urls.allowedUrls.placeholder')
								"
								:disabled="disabled"
								test-id="agent-guardrail-allowed-urls"
							/>
						</div>
						<div :class="$style.field">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.urls.allowedSchemes.label') }}
							</N8nText>
							<AgentTagInput
								v-model="allowedSchemes"
								:placeholder="
									i18n.baseText('agents.builder.guardrails.urls.allowedSchemes.placeholder')
								"
								:disabled="disabled"
								test-id="agent-guardrail-allowed-schemes"
							/>
						</div>
						<div :class="$style.switchRow">
							<N8nText size="medium">
								{{ i18n.baseText('agents.builder.guardrails.urls.blockUserinfo.label') }}
							</N8nText>
							<N8nSwitch
								:model-value="blockUserinfo"
								:disabled="disabled"
								size="small"
								:aria-label="i18n.baseText('agents.builder.guardrails.urls.blockUserinfo.label')"
								data-testid="agent-guardrail-block-userinfo"
								@update:model-value="blockUserinfo = $event"
							/>
						</div>
						<div :class="$style.switchRow">
							<N8nText size="medium">
								{{ i18n.baseText('agents.builder.guardrails.urls.allowSubdomains.label') }}
							</N8nText>
							<N8nSwitch
								:model-value="allowSubdomains"
								:disabled="disabled"
								size="small"
								:aria-label="i18n.baseText('agents.builder.guardrails.urls.allowSubdomains.label')"
								data-testid="agent-guardrail-allow-subdomains"
								@update:model-value="allowSubdomains = $event"
							/>
						</div>
					</template>

					<template v-else-if="selectedKind === 'workflow'">
						<div :class="$style.field">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.workflow.checkWorkflow.label') }}
								<N8nText color="primary" bold size="small">*</N8nText>
							</N8nText>
							<AgentWorkflowPicker
								:model-value="checkWorkflowId"
								:project-id="projectId"
								:disabled="disabled"
								for-guardrail-check
								:aria-invalid="checkWorkflowError"
								:aria-describedby="
									checkWorkflowError ? 'agent-guardrail-check-workflow-error' : undefined
								"
								data-testid="agent-guardrail-check-workflow"
								@update:model-value="checkWorkflowId = $event"
								@created="toolTelemetry.trackGuardrailCheckWorkflowCreated"
							/>
							<N8nText size="small" :class="$style.hint">
								{{ i18n.baseText('agents.builder.guardrails.workflow.checkWorkflow.hint') }}
							</N8nText>
							<N8nText
								v-if="checkWorkflowError"
								id="agent-guardrail-check-workflow-error"
								size="small"
								color="danger"
								:class="$style.hint"
							>
								{{ i18n.baseText('agents.builder.guardrails.validation.checkWorkflow') }}
							</N8nText>
						</div>
					</template>

					<template v-else>
						<div :class="$style.field">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.model.prompt.label') }}
							</N8nText>
							<N8nInput
								:model-value="prompt"
								type="textarea"
								:rows="3"
								:placeholder="i18n.baseText('agents.builder.guardrails.model.prompt.placeholder')"
								:disabled="disabled"
								data-testid="agent-guardrail-prompt"
								@update:model-value="prompt = $event"
							/>
							<N8nText size="small" :class="$style.hint">
								{{ i18n.baseText('agents.builder.guardrails.model.prompt.hint') }}
							</N8nText>
						</div>
						<div :class="$style.field">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.model.threshold.label') }}
							</N8nText>
							<N8nInputNumber
								:model-value="threshold"
								:min="0"
								:max="1"
								:step="0.05"
								:precision="2"
								:controls="false"
								:disabled="disabled"
								:class="$style.thresholdInput"
								:placeholder="
									i18n.baseText('agents.builder.guardrails.model.threshold.placeholder')
								"
								:aria-invalid="thresholdError"
								:aria-describedby="thresholdError ? 'agent-guardrail-threshold-error' : undefined"
								data-testid="agent-guardrail-threshold"
								@update:model-value="threshold = $event ?? undefined"
							/>
							<N8nText size="small" :class="$style.hint">
								{{ i18n.baseText('agents.builder.guardrails.model.threshold.hint') }}
							</N8nText>
							<N8nText
								v-if="thresholdError"
								id="agent-guardrail-threshold-error"
								size="small"
								color="danger"
								:class="$style.hint"
							>
								{{ i18n.baseText('agents.builder.guardrails.validation.threshold') }}
							</N8nText>
						</div>
					</template>
				</div>
			</div>

			<div :class="$style.group" data-testid="agent-guardrail-trigger-group">
				<div :class="$style.field">
					<N8nText size="medium" bold>
						{{ i18n.baseText('agents.builder.guardrails.response.label') }}
						<N8nText color="primary" bold size="small">*</N8nText>
					</N8nText>
					<N8nSelect
						:model-value="response"
						size="small"
						:disabled="disabled"
						:aria-invalid="responseInvalid"
						:aria-describedby="responseInvalid ? 'agent-guardrail-response-error' : undefined"
						data-testid="agent-guardrail-response"
						@update:model-value="response = $event"
					>
						<N8nOption
							v-for="option in responseOptions"
							:key="option.value"
							:value="option.value"
							:label="option.label"
						/>
					</N8nSelect>
					<N8nText
						v-if="responseInvalid"
						id="agent-guardrail-response-error"
						size="small"
						color="danger"
						:class="$style.hint"
					>
						{{ i18n.baseText('agents.builder.guardrails.validation.response') }}
					</N8nText>
				</div>

				<div v-if="response === 'approval'" :class="$style.field">
					<N8nText size="medium" bold>
						{{ i18n.baseText('agents.builder.guardrails.approval.configuration.label') }}
						<N8nText color="primary" bold size="small">*</N8nText>
					</N8nText>
					<N8nSelect
						v-if="approvalConfigurationOptions.length > 0"
						:model-value="approvalConfigurationId"
						size="small"
						:disabled="disabled"
						:aria-invalid="approvalTargetError"
						:aria-describedby="approvalTargetError ? 'agent-guardrail-approval-error' : undefined"
						data-testid="agent-guardrail-approval-configuration"
						@update:model-value="approvalConfigurationId = $event"
					>
						<N8nOption
							v-for="option in approvalConfigurationOptions"
							:key="option.value"
							:value="option.value"
							:label="option.label"
						/>
					</N8nSelect>
					<N8nText v-else size="small" :class="$style.hint">
						{{ i18n.baseText('agents.builder.guardrails.approval.configuration.none') }}
					</N8nText>
					<N8nText
						v-if="approvalTargetError"
						id="agent-guardrail-approval-error"
						size="small"
						color="danger"
						:class="$style.hint"
					>
						{{ i18n.baseText('agents.builder.guardrails.validation.approvalTarget') }}
					</N8nText>
					<AgentApprovalDestinationMenu
						v-if="approvalContext"
						:context="approvalContext"
						:project-id="projectId ?? ''"
						:disabled="disabled"
						workflow-only
						:class="$style.addReview"
						:label="i18n.baseText('agents.builder.guardrails.approval.configuration.add')"
						data-testid="agent-guardrail-approval-configuration-add"
						@select="addApprovalConfiguration"
					/>
				</div>

				<div v-if="showStageSelect" :class="$style.divider" aria-hidden="true" />

				<div v-if="showStageSelect" :class="$style.field">
					<N8nText size="medium" bold>
						{{ i18n.baseText('agents.builder.guardrails.stage.label') }}
					</N8nText>
					<N8nSelect
						:model-value="stageSelectValue"
						size="small"
						:disabled="disabled"
						:aria-invalid="stageInvalid"
						:aria-describedby="stageInvalid ? 'agent-guardrail-stage-error' : undefined"
						data-testid="agent-guardrail-stage"
						@update:model-value="onStageSelect"
					>
						<N8nOption
							v-for="option in stageOptions"
							:key="option.value"
							:value="option.value"
							:label="option.label"
						/>
					</N8nSelect>
					<N8nText
						v-if="stageInvalid"
						id="agent-guardrail-stage-error"
						size="small"
						color="danger"
						:class="$style.hint"
					>
						{{ i18n.baseText('agents.builder.guardrails.validation.stage') }}
					</N8nText>
				</div>

				<div v-if="selectedTarget === 'tool'" :class="$style.divider" aria-hidden="true" />

				<div v-if="selectedTarget === 'tool'" :class="$style.field">
					<div :class="$style.switchRow">
						<div :class="$style.switchLabel">
							<N8nText size="medium" bold>
								{{ i18n.baseText('agents.builder.guardrails.tools.all') }}
								<N8nText color="primary" bold size="small">*</N8nText>
							</N8nText>
							<N8nText size="small" :class="$style.hint">
								{{ i18n.baseText('agents.builder.guardrails.tools.toggleHint') }}
							</N8nText>
						</div>
						<!-- On, the guardrail covers every tool. Off narrows to the picked list below. -->
						<N8nSwitch
							:model-value="toolScope === 'all'"
							:disabled="disabled"
							size="small"
							:aria-label="i18n.baseText('agents.builder.guardrails.tools.all')"
							data-testid="agent-guardrail-tools-all"
							@update:model-value="toolScope = $event ? 'all' : 'selected'"
						/>
					</div>
					<template v-if="toolScope === 'selected'">
						<N8nText size="small" :class="$style.hint">
							{{ i18n.baseText('agents.builder.guardrails.tools.selectedHint') }}
						</N8nText>
						<N8nSelect
							v-if="toolOptions.length > 0"
							:model-value="selectedToolKeys"
							multiple
							size="small"
							:disabled="disabled"
							:class="$style.toolSelect"
							:aria-invalid="toolsError"
							:aria-describedby="toolsError ? 'agent-guardrail-tools-error' : undefined"
							data-testid="agent-guardrail-tools-picker"
							@update:model-value="selectedToolKeys = $event"
						>
							<N8nOption
								v-for="option in toolOptions"
								:key="option.key"
								:value="option.key"
								:label="option.label"
							/>
						</N8nSelect>
						<N8nText v-else size="small" :class="$style.hint">
							{{ i18n.baseText('agents.builder.guardrails.tools.none') }}
						</N8nText>
						<N8nText
							v-if="toolsError"
							id="agent-guardrail-tools-error"
							size="small"
							color="danger"
							:class="$style.hint"
						>
							{{ i18n.baseText('agents.builder.guardrails.validation.tools') }}
						</N8nText>
					</template>
				</div>

				<N8nCallout
					v-if="selectedTarget === 'tool'"
					theme="info"
					slim
					data-testid="agent-guardrail-tools-callout"
				>
					{{ i18n.baseText('agents.builder.guardrails.tools.callout') }}
				</N8nCallout>
			</div>
		</div>

		<template v-if="isEditing" #footerLeft>
			<N8nButton
				variant="ghost"
				:disabled="disabled"
				data-testid="agent-guardrail-remove"
				@click="onRemove"
			>
				<template #icon><N8nIcon icon="trash-2" :size="16" /></template>
				{{ i18n.baseText('agents.builder.guardrails.remove') }}
			</N8nButton>
		</template>
		<template #footerActions>
			<N8nButton
				variant="solid"
				:disabled="disabled"
				data-testid="agent-guardrail-save"
				@click="onSave"
			>
				{{
					isEditing
						? i18n.baseText('generic.save')
						: i18n.baseText('agents.builder.guardrails.create')
				}}
			</N8nButton>
		</template>
	</AgentModal>
</template>

<style module lang="scss">
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

/* Element Plus natively selects a focused select's label, so the app-wide
   brand-tinted ::selection reads as a pink highlight on the chosen value.
   Keep the selection invisible on selects; the prompt textarea keeps its
   normal selection tint. */
.content :global(.el-select *)::selection {
	background-color: transparent;
}

/* The type row and the kind fields share one card. The line between them stays inside it. */
.kindCard {
	display: flex;
	flex-direction: column;
	border: var(--border);
	border-radius: var(--radius--md);
}

.kindHeader {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm);
}

/* Stacks the trigger fields with the later blocks. */
.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.divider {
	flex: initial;
	height: var(--border-width);
	background-color: var(--border-color--subtle);
}

.targetToggle {
	display: flex;
	gap: var(--spacing--3xs);
}

.targetOption {
	flex: 1;
	padding: var(--spacing--3xs) var(--spacing--2xs);
	border: var(--border-width) var(--border-style) var(--border-color--subtle);
	border-radius: var(--border-radius--base);
	background-color: transparent;
	color: var(--text-color--subtler);
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--medium);
	cursor: pointer;
	transition:
		border-color 0.15s ease,
		color 0.15s ease;

	&:hover:not(:disabled) {
		border-color: var(--color--primary);
		color: var(--text-color);
	}
}

.targetOptionActive {
	border-color: var(--color--primary);
	color: var(--color--primary);
}

.kindOptions {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm);
}

/* Label left, control right: the type field is one row, per the wireframe. */
.inlineRow {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.typeTrigger {
	width: fit-content;
	max-width: 60%;
}

.typeTriggerLabel {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.switchRow {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

/* The switch row's label block: bold label with its helper text below. */
.switchLabel {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

/* The "All entities" switch sits at the row's right end, label beside it. */
.allToggle {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.thresholdInput {
	width: 10rem;
}

.toolSelect {
	width: 100%;
}

/* Element Plus sizes the pills of a large multiple select as tall boxes with
   equal padding on every side. Slim them so the horizontal padding outweighs
   the vertical, matching the N8nTag pill shape. */
.tagSelect :global(.el-select__tags .el-tag) {
	height: var(--height--xs);
	padding: 0 var(--spacing--2xs);
	line-height: var(--line-height--xs);
}

.hint {
	color: var(--text-color--subtler);
}

/* Sits under the empty-state hint as the field's action row. */
.addReview {
	margin-top: var(--spacing--3xs);
	align-self: flex-start;
}
</style>
