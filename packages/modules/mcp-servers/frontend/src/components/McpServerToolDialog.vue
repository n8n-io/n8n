<script setup lang="ts">
import {
	isReservedMcpServerToolName,
	isValidFixedInputValue,
	mcpServerToolInputEnumSchema,
	MCP_SERVER_TOOL_NAME_MAX_LENGTH,
	mcpServerToolNameSchema,
	type McpServerToolAiInputSettings,
	type McpServerToolDetailResponse,
	type McpServerToolDraftField,
	type McpServerToolFieldType,
	type McpServerToolFixedInputValue,
	type McpServerToolInputField,
	type McpServerToolInputMode,
	type McpServerToolInputSettings,
	type McpServerToolKind,
	type McpServerToolResponse,
	type UpdateMcpServerToolDto,
} from '@n8n/api-types';
import {
	N8nButton,
	N8nIcon,
	N8nIconButton,
	N8nTabs,
	type IconName,
	type TabOptions,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, ref, shallowRef, watch } from 'vue';

import {
	areInputSettingsEqual,
	DEFAULT_AI_INPUT_SETTINGS,
	defaultFixedInputValue,
	formatFixedInputValue,
	parseFixedInputValue,
	toInputSettings,
} from '../utils/tool-input-settings';
import McpServerAgentToolContent from './McpServerAgentToolContent.vue';
import McpServerToolGenerateButton from './McpServerToolGenerateButton.vue';
import McpServerToolModalShell from './McpServerToolModalShell.vue';
import McpServerWorkflowToolContent from './McpServerWorkflowToolContent.vue';

const KIND_ICONS: Record<McpServerToolKind, IconName> = {
	workflow: 'workflow',
	node: 'wrench',
	agent: 'bot',
	skill: 'book-open',
};

function fixedErrorKey(type: McpServerToolFieldType) {
	switch (type) {
		case 'string':
			return 'mcpServers.tools.modal.inputs.fixedError.string' as const;
		case 'number':
			return 'mcpServers.tools.modal.inputs.fixedError.number' as const;
		case 'boolean':
			return 'mcpServers.tools.modal.inputs.fixedError.boolean' as const;
		case 'array':
			return 'mcpServers.tools.modal.inputs.fixedError.array' as const;
		case 'object':
			return 'mcpServers.tools.modal.inputs.fixedError.object' as const;
		case 'any':
			return 'mcpServers.tools.modal.inputs.fixedError.any' as const;
	}
}

const props = withDefaults(
	defineProps<{
		tool: McpServerToolResponse | null;
		detail?: McpServerToolDetailResponse | null;
		detailLoading?: boolean;
		detailError?: boolean;
		canUpdate: boolean;
		/** The builder can edit, and the n8n Assistant can write drafts. */
		canGenerate?: boolean;
		/** The first draft after the add runs. */
		drafting?: boolean;
		/** A save request is running for this tool. */
		saving?: boolean;
		/** A remove request is running for this tool. */
		removing?: boolean;
		/** The fields for which a "Generate" call runs. */
		generating?: McpServerToolDraftField[];
		/** Latest non-persisted "Generate" draft for each field, applied only on Save. */
		draftedName?: { value: string; revision: number } | null;
		draftedDescription?: { value: string; revision: number } | null;
		/** The inputs for which a "Generate" call runs. */
		generatingInputs?: string[];
		/** Latest non-persisted "Generate" draft of each input description, applied only on Save. */
		draftedInputDescriptions?: Record<string, { value: string; revision: number }>;
		/** The URL of the source workflow or agent, which opens in a new tab. */
		sourceHref: string | null;
		showBack?: boolean;
	}>(),
	{
		detail: null,
		detailLoading: false,
		detailError: false,
		canGenerate: false,
		drafting: false,
		saving: false,
		removing: false,
		generating: () => [],
		draftedName: null,
		draftedDescription: null,
		generatingInputs: () => [],
		draftedInputDescriptions: () => ({}),
		showBack: false,
	},
);

const emit = defineEmits<{
	close: [];
	save: [changes: UpdateMcpServerToolDto];
	remove: [];
	generate: [field: Exclude<McpServerToolDraftField, 'inputDescription'>];
	generateInput: [name: string];
	retryDetail: [];
	back: [];
}>();

const i18n = useI18n();
/** Kept across close so the dialog header and body do not clear during the fade-out animation. */
const displayedTool = ref<McpServerToolResponse | null>(props.tool);
const displayedDetail = shallowRef<McpServerToolDetailResponse | null>(props.detail);
const displayedSourceHref = ref<string | null>(props.sourceHref);
const toolName = ref('');
const description = ref('');
/** The edited settings of each trigger input, by input name. */
const inputSettings = shallowRef<Record<string, McpServerToolInputSettings>>({});
/** In-progress raw text for fixed inputs so incomplete JSON or decimals stay editable. */
const fixedRawValues = ref<Record<string, string>>({});
/** Per-session mode caches so toggling AI <-> Fixed preserves edits until Save or Cancel. */
let cachedAiSettings: Record<string, McpServerToolAiInputSettings> = {};
let cachedFixedValues: Record<string, { value: McpServerToolFixedInputValue; raw?: string }> = {};
/** The last loaded detail of the open tool, to see which input settings changed on the server. */
let loadedDetail: McpServerToolDetailResponse | null = null;
/** The revision of the last "Generate" draft applied to each input. */
let appliedInputRevisions: Record<string, number> = {};
const tab = ref<'general' | 'advanced'>('general');
const workflowContentRef = ref<InstanceType<typeof McpServerWorkflowToolContent> | null>(null);

watch(
	() => props.tool,
	(tool, previous) => {
		if (!tool) return;
		displayedTool.value = tool;
		displayedSourceHref.value = props.sourceHref;
		const openedOrSwitched = !previous || tool.id !== previous.id;
		if (openedOrSwitched) {
			toolName.value = tool.toolName;
			description.value = tool.description;
			inputSettings.value = {};
			fixedRawValues.value = {};
			cachedAiSettings = {};
			cachedFixedValues = {};
			loadedDetail = null;
			appliedInputRevisions = {};
			tab.value = 'general';
			return;
		}
		if (tool.toolName !== previous.toolName) {
			toolName.value = tool.toolName;
		}
		if (tool.description !== previous.description) {
			description.value = tool.description;
		}
	},
	{ immediate: true },
);

watch(
	() => props.detail,
	(detail) => {
		if (!props.tool) return;
		displayedDetail.value = detail;
		if (!detail || detail.id !== props.tool.id) return;
		// A reload keeps the edits of the builder. Only inputs that changed on the server change here.
		const previous = loadedDetail?.id === detail.id ? loadedDetail : null;
		const next = { ...inputSettings.value };
		const nextRaw = { ...fixedRawValues.value };
		for (const input of detail.inputs) {
			const before = previous?.inputs.find(({ name }) => name === input.name);
			const nextSetting = toInputSettings(input);
			const changedOnServer =
				!before || !areInputSettingsEqual(toInputSettings(before), nextSetting);
			if (!(input.name in next) || changedOnServer) {
				next[input.name] = nextSetting;
				delete nextRaw[input.name];
			}
		}
		inputSettings.value = next;
		fixedRawValues.value = nextRaw;
		loadedDetail = detail;
	},
	{ immediate: true },
);

watch(
	() => props.draftedInputDescriptions,
	(drafts) => {
		if (!props.tool) return;
		for (const [name, draft] of Object.entries(drafts)) {
			if ((appliedInputRevisions[name] ?? 0) >= draft.revision) continue;
			appliedInputRevisions[name] = draft.revision;
			const current = inputSettings.value[name] ?? DEFAULT_AI_INPUT_SETTINGS;
			if (current.mode !== 'ai') continue;
			inputSettings.value = {
				...inputSettings.value,
				[name]: { ...current, description: draft.value },
			};
		}
	},
	{ deep: true },
);

watch(
	() => props.sourceHref,
	(href) => {
		if (props.tool) displayedSourceHref.value = href;
	},
);

watch(
	() => props.draftedName,
	(draft) => {
		if (props.tool && draft) toolName.value = draft.value;
	},
);

watch(
	() => props.draftedDescription,
	(draft) => {
		if (props.tool && draft) description.value = draft.value;
	},
);

function onChangeInputMode(field: McpServerToolInputField, mode: McpServerToolInputMode) {
	const current = inputSettings.value[field.name] ?? DEFAULT_AI_INPUT_SETTINGS;
	if (current.mode === mode) return;

	if (mode === 'fixed') {
		if (current.mode === 'ai') cachedAiSettings[field.name] = current;
		const restored = cachedFixedValues[field.name] ?? {
			value: defaultFixedInputValue(field.type),
		};
		inputSettings.value = {
			...inputSettings.value,
			[field.name]: { mode: 'fixed', value: restored.value },
		};
		const nextRaw = { ...fixedRawValues.value };
		if (restored.raw !== undefined) nextRaw[field.name] = restored.raw;
		else delete nextRaw[field.name];
		fixedRawValues.value = nextRaw;
		return;
	}

	if (current.mode === 'fixed') {
		cachedFixedValues[field.name] = {
			value: current.value,
			...(Object.prototype.hasOwnProperty.call(fixedRawValues.value, field.name)
				? { raw: fixedRawValues.value[field.name] }
				: {}),
		};
	}
	const restored = cachedAiSettings[field.name] ?? DEFAULT_AI_INPUT_SETTINGS;
	inputSettings.value = {
		...inputSettings.value,
		[field.name]: restored,
	};
	if (Object.prototype.hasOwnProperty.call(fixedRawValues.value, field.name)) {
		const nextRaw = { ...fixedRawValues.value };
		delete nextRaw[field.name];
		fixedRawValues.value = nextRaw;
	}
}

function onUpdateAiInput(
	name: string,
	change: Partial<Omit<McpServerToolAiInputSettings, 'mode'>>,
) {
	const current = inputSettings.value[name];
	const base = current?.mode === 'ai' ? current : DEFAULT_AI_INPUT_SETTINGS;
	inputSettings.value = {
		...inputSettings.value,
		[name]: { ...base, ...change },
	};
}

function onUpdateFixedRaw(field: McpServerToolInputField, raw: string) {
	fixedRawValues.value = { ...fixedRawValues.value, [field.name]: raw };
	const parsed = parseFixedInputValue(raw, field.type);
	if (parsed.ok) {
		inputSettings.value = {
			...inputSettings.value,
			[field.name]: { mode: 'fixed', value: parsed.value },
		};
	}
}

function onUpdateFixedBoolean(name: string, value: boolean) {
	inputSettings.value = {
		...inputSettings.value,
		[name]: { mode: 'fixed', value },
	};
}

const open = computed({
	get: () => props.tool !== null,
	set: (value: boolean) => {
		if (!value) emit('close');
	},
});

const kindIcon = computed<IconName>(() =>
	displayedTool.value ? KIND_ICONS[displayedTool.value.kind] : 'workflow',
);
const isGeneratingName = computed(() => props.generating.includes('toolName'));
const isGeneratingDescription = computed(() => props.generating.includes('description'));
// A broken tool has no published workflow to read, so the server refuses its draft.
const showGenerate = computed(
	() => props.canGenerate && !props.drafting && !displayedTool.value?.brokenReason,
);
const nameInvalid = computed(() => !mcpServerToolNameSchema.safeParse(toolName.value).success);
const titleError = computed(() =>
	props.canUpdate && !props.drafting && nameInvalid.value
		? i18n.baseText(
				isReservedMcpServerToolName(toolName.value)
					? 'mcpServers.tools.row.toolNameReserved'
					: 'mcpServers.tools.row.toolNameInvalid',
			)
		: '',
);
const titleHint = computed(() =>
	props.canUpdate && !props.drafting && !nameInvalid.value
		? i18n.baseText('mcpServers.tools.row.toolNameHint')
		: '',
);
const inputErrors = computed<Record<string, string>>(() => {
	if (!props.canUpdate || props.drafting) return {};
	const errors: Record<string, string> = {};
	for (const field of displayedDetail.value?.inputs ?? []) {
		const current = inputSettings.value[field.name];
		if (!current) continue;
		if (current.mode === 'ai') {
			if (
				current.enum &&
				(!mcpServerToolInputEnumSchema.safeParse(current.enum).success ||
					current.enum.some((value) => !isValidFixedInputValue(value, field.type)))
			) {
				errors[field.name] = i18n.baseText('mcpServers.tools.modal.inputs.choicesError', {
					interpolate: { type: field.type },
				});
			}
			continue;
		}
		if (field.type === 'boolean') {
			if (current.value !== null && typeof current.value !== 'boolean') {
				errors[field.name] = i18n.baseText(fixedErrorKey('boolean'));
			}
			continue;
		}
		if (field.type === 'string') {
			if (current.value !== null && typeof current.value !== 'string') {
				errors[field.name] = i18n.baseText(fixedErrorKey('string'));
			}
			continue;
		}
		const raw = Object.prototype.hasOwnProperty.call(fixedRawValues.value, field.name)
			? fixedRawValues.value[field.name]
			: formatFixedInputValue(current.value, field.type);
		if (!parseFixedInputValue(raw, field.type).ok) {
			errors[field.name] =
				raw.trim() === ''
					? i18n.baseText('mcpServers.tools.modal.inputs.fixedError.empty')
					: i18n.baseText(fixedErrorKey(field.type));
		}
	}
	return errors;
});
const hasInvalidInput = computed(() => Object.keys(inputErrors.value).length > 0);
const busy = computed(() => props.saving || props.removing);
const saveDisabled = computed(
	() =>
		props.drafting ||
		isGeneratingName.value ||
		isGeneratingDescription.value ||
		props.generatingInputs.length > 0,
);
const isWorkflowTool = computed(() => displayedTool.value?.kind === 'workflow');
const openAgentHref = computed(() =>
	displayedTool.value?.kind === 'agent' &&
	displayedTool.value.brokenReason !== 'deleted' &&
	displayedTool.value.brokenReason !== 'moved'
		? displayedSourceHref.value
		: null,
);
/** An AI input without a description makes AI clients guess its value, so "Advanced" shows a dot. */
const inputMissesDescription = computed(
	() =>
		!props.drafting &&
		(displayedDetail.value?.inputs ?? []).some(({ name }) => {
			const current = inputSettings.value[name];
			if (!current) return true;
			return current.mode === 'ai' && current.description.trim() === '';
		}),
);
const tabOptions = computed<Array<TabOptions<'general' | 'advanced'>>>(() => [
	{ value: 'general', label: i18n.baseText('mcpServers.tools.modal.tabs.general') },
	{
		value: 'advanced',
		label: i18n.baseText('mcpServers.tools.modal.tabs.advanced'),
		notification: inputMissesDescription.value || hasInvalidInput.value,
	},
]);

/** The input settings that differ from the loaded detail, with trimmed AI descriptions. */
function changedInputs(): Record<string, McpServerToolInputSettings> {
	const detail = displayedDetail.value;
	if (!detail || !props.tool || detail.id !== props.tool.id) return {};
	const entries: Array<[string, McpServerToolInputSettings]> = [];
	for (const input of detail.inputs) {
		const edited = inputSettings.value[input.name];
		if (!edited) continue;
		const next: McpServerToolInputSettings =
			edited.mode === 'ai' ? { ...edited, description: edited.description.trim() } : edited;
		if (!areInputSettingsEqual(next, toInputSettings(input))) {
			entries.push([input.name, next]);
		}
	}
	return Object.fromEntries(entries);
}

async function handleSave() {
	if (!props.tool || !props.canUpdate || props.drafting || busy.value || nameInvalid.value) return;
	if (hasInvalidInput.value) {
		tab.value = 'advanced';
		await nextTick();
		workflowContentRef.value?.focusFirstInvalidInput();
		return;
	}
	const changes: UpdateMcpServerToolDto = {};
	if (toolName.value !== props.tool.toolName) {
		changes.toolName = toolName.value;
	}
	const trimmedDescription = description.value.trim();
	if (trimmedDescription !== props.tool.description) {
		changes.description = trimmedDescription;
	}
	const inputs = changedInputs();
	if (Object.keys(inputs).length > 0) {
		changes.inputs = inputs;
	}
	if (Object.keys(changes).length === 0) {
		emit('close');
		return;
	}
	emit('save', changes);
}
</script>

<template>
	<McpServerToolModalShell
		v-model:open="open"
		:title="toolName"
		:editable-title="canUpdate && !drafting"
		:title-max-length="MCP_SERVER_TOOL_NAME_MAX_LENGTH"
		:title-error="titleError"
		:title-hint="titleHint"
		:title-loading="isGeneratingName"
		:aria-description="
			i18n.baseText(
				displayedTool?.kind === 'agent'
					? 'mcpServers.tools.dialog.ariaDescription.agent'
					: 'mcpServers.tools.dialog.ariaDescription',
			)
		"
		:can-update="canUpdate"
		:saving="saving"
		:save-disabled="saveDisabled"
		:busy="busy"
		:show-back="showBack"
		@update:title="toolName = $event"
		@save="handleSave"
		@back="emit('back')"
	>
		<template #titlePrefix>
			<N8nIcon :icon="kindIcon" :size="18" />
		</template>

		<template v-if="openAgentHref" #headerActions>
			<N8nIconButton
				icon="external-link"
				variant="ghost"
				size="small"
				:href="openAgentHref"
				target="_blank"
				rel="noopener noreferrer"
				:title="i18n.baseText('mcpServers.tools.modal.openAgent')"
				:aria-label="i18n.baseText('mcpServers.tools.modal.openAgent')"
				data-test-id="mcp-tool-dialog-open-agent"
				data-attr="mcp-tool-dialog-open-agent"
			/>
		</template>

		<template v-if="showGenerate" #titleFooterAction>
			<McpServerToolGenerateButton
				:disabled="isGeneratingName || busy"
				test-id="mcp-tool-dialog-generate-name"
				@click="emit('generate', 'toolName')"
			/>
		</template>

		<template v-if="isWorkflowTool" #tabs>
			<N8nTabs
				v-model="tab"
				:options="tabOptions"
				size="small"
				data-test-id="mcp-tool-dialog-tab-list"
			/>
		</template>

		<McpServerWorkflowToolContent
			v-if="displayedTool && displayedTool.kind === 'workflow'"
			ref="workflowContentRef"
			v-model:description="description"
			:tab="tab"
			:tool="displayedTool"
			:detail="displayedDetail"
			:detail-loading="detailLoading"
			:detail-error="detailError"
			:input-settings="inputSettings"
			:fixed-raw-values="fixedRawValues"
			:input-errors="inputErrors"
			:can-update="canUpdate"
			:show-generate="showGenerate"
			:drafting="drafting"
			:generating-description="isGeneratingDescription"
			:generating-inputs="generatingInputs"
			:busy="busy"
			:workflow-href="displayedSourceHref"
			@generate-description="emit('generate', 'description')"
			@generate-input="emit('generateInput', $event)"
			@change-input-mode="onChangeInputMode"
			@update-ai-input="onUpdateAiInput"
			@update-fixed-raw="onUpdateFixedRaw"
			@update-fixed-boolean="onUpdateFixedBoolean"
			@retry-detail="emit('retryDetail')"
		/>

		<McpServerAgentToolContent
			v-else-if="displayedTool && displayedTool.kind === 'agent'"
			v-model:description="description"
			:tool="displayedTool"
			:can-update="canUpdate"
			:show-generate="showGenerate"
			:drafting="drafting"
			:generating-description="isGeneratingDescription"
			:busy="busy"
			@generate-description="emit('generate', 'description')"
		/>

		<template v-if="canUpdate" #footerLeft>
			<N8nButton
				variant="ghost"
				icon="trash-2"
				:label="i18n.baseText('mcpServers.tools.row.remove')"
				:loading="removing"
				:disabled="busy"
				data-test-id="mcp-tool-dialog-remove"
				data-attr="mcp-tool-dialog-remove"
				@click="emit('remove')"
			/>
		</template>
	</McpServerToolModalShell>
</template>
