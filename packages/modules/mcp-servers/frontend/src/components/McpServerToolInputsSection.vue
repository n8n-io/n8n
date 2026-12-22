<script setup lang="ts">
import {
	MCP_SERVER_TOOL_INPUT_DESCRIPTION_MAX_LENGTH,
	type CustomMcpWorkflowTriggerKind,
	type McpServerToolAiInputSettings,
	type McpServerToolFieldType,
	type McpServerToolInputField,
	type McpServerToolInputMode,
	type McpServerToolInputSettings,
} from '@n8n/api-types';
import {
	N8nBadge,
	N8nButton,
	N8nInput,
	N8nSegmentControl,
	N8nSpinner,
	N8nSwitch,
	N8nTagsInput2,
	N8nText,
	type SegmentOption,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed, useId } from 'vue';
import { I18nT } from 'vue-i18n';

import {
	DEFAULT_AI_INPUT_SETTINGS,
	formatFixedInputValue,
	formatReadonlyFixedValue,
	parseInputChoices,
} from '../utils/tool-input-settings';
import McpServerToolGenerateButton from './McpServerToolGenerateButton.vue';

function fixedPlaceholderKey(type: Exclude<McpServerToolFieldType, 'boolean'>) {
	switch (type) {
		case 'string':
			return 'mcpServers.tools.modal.inputs.fixedPlaceholder.string' as const;
		case 'number':
			return 'mcpServers.tools.modal.inputs.fixedPlaceholder.number' as const;
		case 'array':
			return 'mcpServers.tools.modal.inputs.fixedPlaceholder.array' as const;
		case 'object':
			return 'mcpServers.tools.modal.inputs.fixedPlaceholder.object' as const;
		case 'any':
			return 'mcpServers.tools.modal.inputs.fixedPlaceholder.any' as const;
	}
}

// The trigger inputs of a workflow tool. Each input is either filled by the AI (with an optional
// description for the model and a Required setting) or pinned to a fixed value. A viewer sees the
// configured settings as text.
const props = defineProps<{
	trigger?: CustomMcpWorkflowTriggerKind;
	inputs: McpServerToolInputField[];
	settings: Record<string, McpServerToolInputSettings>;
	fixedRawValues: Record<string, string>;
	inputErrors: Record<string, string>;
	loading: boolean;
	error: boolean;
	canUpdate: boolean;
	showGenerate: boolean;
	/** The names of the inputs for which a "Generate" call runs. */
	generating: string[];
	/** The first draft after the add runs, so the builder cannot edit yet. */
	drafting: boolean;
	busy?: boolean;
}>();

const emit = defineEmits<{
	'change-mode': [field: McpServerToolInputField, mode: McpServerToolInputMode];
	'update-ai': [name: string, change: Partial<Omit<McpServerToolAiInputSettings, 'mode'>>];
	'update-fixed-raw': [field: McpServerToolInputField, raw: string];
	'update-fixed-boolean': [name: string, value: boolean];
	generate: [name: string];
	'retry-detail': [];
}>();

const i18n = useI18n();
const idPrefix = useId();

const modeOptions = computed<Array<SegmentOption<McpServerToolInputMode>>>(() => [
	{ value: 'ai', label: i18n.baseText('mcpServers.tools.modal.inputs.mode.ai') },
	{ value: 'fixed', label: i18n.baseText('mcpServers.tools.modal.inputs.mode.fixed') },
]);

function setting(name: string): McpServerToolInputSettings {
	return props.settings[name] ?? DEFAULT_AI_INPUT_SETTINGS;
}

function aiSetting(name: string): McpServerToolAiInputSettings {
	const current = setting(name);
	return current.mode === 'ai' ? current : DEFAULT_AI_INPUT_SETTINGS;
}

function fixedDisplayValue(field: McpServerToolInputField): string {
	if (Object.prototype.hasOwnProperty.call(props.fixedRawValues, field.name)) {
		return props.fixedRawValues[field.name];
	}
	const current = setting(field.name);
	return current.mode === 'fixed' ? formatFixedInputValue(current.value, field.type) : '';
}

function fixedBooleanValue(name: string): boolean {
	const current = setting(name);
	return current.mode === 'fixed' && current.value === true;
}

function fixedBooleanLabel(field: McpServerToolInputField): string {
	const current = setting(field.name);
	if (current.mode !== 'fixed') return 'false';
	if (typeof current.value === 'boolean') return current.value ? 'true' : 'false';
	return formatReadonlyFixedValue(current.value, field.type) ?? 'null';
}

function readonlyFixedText(field: McpServerToolInputField): string | null {
	const current = setting(field.name);
	if (current.mode !== 'fixed') return null;
	return formatReadonlyFixedValue(current.value, field.type);
}

// Quote strings on an untyped input so that "1" and 1 stay distinct when a tag changes.
function choiceTags(field: McpServerToolInputField): string[] {
	return aiSetting(field.name).enum?.map((value) => formatFixedInputValue(value, field.type)) ?? [];
}

function isJsonType(type: McpServerToolFieldType): type is 'array' | 'object' | 'any' {
	return type === 'array' || type === 'object' || type === 'any';
}

function isGenerating(name: string) {
	return props.generating.includes(name);
}

/** Input names can hold any character, so the element IDs use the position. */
function descriptionId(index: number) {
	return `${idPrefix}-input-${index}-description`;
}

function choicesId(index: number) {
	return `${idPrefix}-input-${index}-choices`;
}

function requiredId(index: number) {
	return `${idPrefix}-input-${index}-required`;
}

function fixedValueId(index: number) {
	return `${idPrefix}-input-${index}-fixed`;
}

function inputErrorId(index: number) {
	return `${idPrefix}-input-${index}-error`;
}
</script>

<template>
	<section :class="$style.section" data-test-id="mcp-tool-dialog-inputs-section">
		<div :class="$style.title">
			<N8nText tag="h4" size="small" bold>
				{{ i18n.baseText('mcpServers.tools.modal.inputs.title') }}
			</N8nText>
			<N8nText v-if="!loading && !error" size="small" color="text-light">
				{{ inputs.length }}
			</N8nText>
		</div>
		<N8nText tag="p" size="small" color="text-light">
			<template v-if="trigger === 'webhook'">{{
				i18n.baseText('mcpServers.tools.modal.inputs.webhook')
			}}</template>
			<template v-else-if="trigger === 'chatTrigger'">{{
				i18n.baseText('mcpServers.tools.modal.inputs.chatTrigger')
			}}</template>
			<template v-else>{{ i18n.baseText('mcpServers.tools.modal.inputs.intro') }}</template>
		</N8nText>

		<N8nLoading v-if="loading" :rows="2" data-test-id="mcp-tool-dialog-inputs-loading" />
		<div v-else-if="error" :class="$style.errorRow" data-test-id="mcp-tool-dialog-detail-error">
			<N8nText size="small" color="danger" role="alert">
				{{ i18n.baseText('mcpServers.tools.modal.detailLoadError') }}
			</N8nText>
			<N8nButton
				variant="ghost"
				size="xsmall"
				:label="i18n.baseText('mcpServers.tools.modal.retry')"
				data-test-id="mcp-tool-dialog-detail-retry"
				@click="emit('retry-detail')"
			/>
		</div>
		<N8nText
			v-else-if="inputs.length === 0"
			size="small"
			color="text-light"
			data-test-id="mcp-tool-dialog-inputs-empty"
		>
			{{ i18n.baseText('mcpServers.tools.modal.inputs.empty') }}
		</N8nText>
		<div v-else :class="$style.list" role="list" data-test-id="mcp-tool-dialog-inputs">
			<div
				v-for="(field, index) in inputs"
				:key="field.name"
				role="listitem"
				:aria-label="field.name"
				:class="$style.input"
				data-test-id="mcp-tool-dialog-input-row"
			>
				<div :class="$style.inputHeader">
					<N8nText size="small" :class="$style.fieldName" data-test-id="mcp-tool-dialog-input-name">
						{{ field.name }}
					</N8nText>
					<N8nText
						v-if="field.label"
						size="small"
						color="text-light"
						:class="$style.fieldLabel"
						data-test-id="mcp-tool-dialog-input-label"
					>
						{{ field.label }}
					</N8nText>
					<N8nBadge theme="tertiary" size="small" data-test-id="mcp-tool-dialog-input-type">
						{{ field.type }}
					</N8nBadge>

					<div v-if="canUpdate" :class="$style.headerControls">
						<div v-if="setting(field.name).mode === 'ai'" :class="$style.required">
							<label :for="requiredId(index)" :class="$style.requiredLabel">
								<N8nText size="small">
									{{ i18n.baseText('mcpServers.tools.modal.inputs.required') }}
								</N8nText>
							</label>
							<N8nSwitch
								:id="requiredId(index)"
								:model-value="aiSetting(field.name).required"
								size="small"
								:disabled="drafting || busy"
								:aria-label="
									i18n.baseText('mcpServers.tools.modal.inputs.requiredAriaLabel', {
										interpolate: { name: field.name },
									})
								"
								data-test-id="mcp-tool-dialog-input-required"
								@update:model-value="emit('update-ai', field.name, { required: $event })"
							/>
						</div>
						<N8nSegmentControl
							:model-value="setting(field.name).mode"
							:options="modeOptions"
							size="small"
							:disabled="drafting || busy || isGenerating(field.name)"
							:aria-label="
								i18n.baseText('mcpServers.tools.modal.inputs.modeAriaLabel', {
									interpolate: { name: field.name },
								})
							"
							data-test-id="mcp-tool-dialog-input-mode"
							@update:model-value="emit('change-mode', field, $event)"
						/>
					</div>

					<N8nText
						v-else-if="setting(field.name).mode === 'fixed'"
						size="small"
						color="text-light"
						:class="$style.headerControls"
						data-test-id="mcp-tool-dialog-input-mode-readonly"
					>
						{{ i18n.baseText('mcpServers.tools.modal.inputs.mode.fixed') }}
					</N8nText>
					<N8nText
						v-else
						size="small"
						color="text-light"
						:class="$style.headerControls"
						data-test-id="mcp-tool-dialog-input-required-readonly"
					>
						{{
							aiSetting(field.name).required
								? i18n.baseText('mcpServers.tools.modal.inputs.required')
								: i18n.baseText('mcpServers.tools.modal.inputs.optional')
						}}
					</N8nText>
				</div>

				<template v-if="setting(field.name).mode === 'ai'">
					<template v-if="canUpdate">
						<label :for="descriptionId(index)" :class="$style.subLabel">
							{{ i18n.baseText('mcpServers.tools.modal.inputs.descriptionLabel') }}
						</label>
						<N8nInput
							:id="descriptionId(index)"
							:model-value="aiSetting(field.name).description"
							type="textarea"
							:rows="2"
							:maxlength="MCP_SERVER_TOOL_INPUT_DESCRIPTION_MAX_LENGTH"
							:placeholder="i18n.baseText('mcpServers.tools.modal.inputs.descriptionPlaceholder')"
							:disabled="drafting || isGenerating(field.name) || busy"
							:class="$style.resizable"
							data-test-id="mcp-tool-dialog-input-description"
							@update:model-value="emit('update-ai', field.name, { description: String($event) })"
						>
							<template v-if="isGenerating(field.name)" #suffix>
								<N8nSpinner
									size="small"
									:class="$style.textareaSpinner"
									data-test-id="mcp-tool-dialog-input-generating"
								/>
							</template>
						</N8nInput>
						<div v-if="showGenerate" :class="$style.inputFooter">
							<McpServerToolGenerateButton
								:disabled="isGenerating(field.name) || busy"
								test-id="mcp-tool-dialog-input-generate"
								@click="emit('generate', field.name)"
							/>
						</div>
					</template>
					<N8nText
						v-else
						tag="p"
						size="small"
						:color="aiSetting(field.name).description ? 'text-dark' : 'text-light'"
						:class="$style.readonlyValue"
						data-test-id="mcp-tool-dialog-input-description-readonly"
					>
						{{
							aiSetting(field.name).description ||
							i18n.baseText('mcpServers.tools.row.noDescription')
						}}
					</N8nText>
					<template v-if="!isJsonType(field.type) || aiSetting(field.name).enum">
						<N8nText
							v-if="canUpdate"
							tag="label"
							:for="choicesId(index)"
							step="2xs"
							color="text-light"
							bold
						>
							{{ i18n.baseText('mcpServers.tools.modal.inputs.choices') }}
						</N8nText>
						<N8nTagsInput2
							v-if="canUpdate"
							:id="choicesId(index)"
							:model-value="choiceTags(field)"
							:placeholder="i18n.baseText('mcpServers.tools.modal.inputs.choicesPlaceholder')"
							:disabled="drafting || busy"
							:aria-invalid="inputErrors[field.name] ? 'true' : undefined"
							:aria-describedby="inputErrors[field.name] ? inputErrorId(index) : undefined"
							add-on-blur
							add-on-paste
							@update:model-value="
								emit('update-ai', field.name, {
									enum: parseInputChoices($event.map(String), field.type),
								})
							"
						/>
						<N8nText
							v-else-if="aiSetting(field.name).enum"
							tag="p"
							size="small"
							:class="$style.readonlyValue"
						>
							<I18nT keypath="mcpServers.tools.modal.inputs.choicesReadonly" scope="global">
								<template #values>
									<template v-for="(value, i) in choiceTags(field)" :key="i">
										{{ i ? ', ' : '' }}<bdi>{{ value }}</bdi>
									</template>
								</template>
							</I18nT>
						</N8nText>
						<N8nText
							v-if="inputErrors[field.name]"
							:id="inputErrorId(index)"
							tag="p"
							size="small"
							color="danger"
						>
							{{ inputErrors[field.name] }}
						</N8nText>
					</template>
				</template>

				<template v-else>
					<template v-if="canUpdate">
						<label :for="fixedValueId(index)" :class="$style.subLabel">
							{{ i18n.baseText('mcpServers.tools.modal.inputs.fixedValueLabel') }}
						</label>
						<div v-if="field.type === 'boolean'" :class="$style.booleanRow">
							<N8nSwitch
								:id="fixedValueId(index)"
								:model-value="fixedBooleanValue(field.name)"
								size="small"
								:disabled="drafting || busy"
								:aria-invalid="inputErrors[field.name] ? 'true' : undefined"
								:aria-describedby="inputErrors[field.name] ? inputErrorId(index) : undefined"
								:aria-label="
									i18n.baseText('mcpServers.tools.modal.inputs.fixedValueAriaLabel', {
										interpolate: { name: field.name },
									})
								"
								data-test-id="mcp-tool-dialog-input-fixed-boolean"
								@update:model-value="emit('update-fixed-boolean', field.name, $event)"
							/>
							<N8nText size="small" data-test-id="mcp-tool-dialog-input-fixed-boolean-value">
								{{ fixedBooleanLabel(field) }}
							</N8nText>
						</div>
						<N8nInput
							v-else-if="isJsonType(field.type)"
							:id="fixedValueId(index)"
							:model-value="fixedDisplayValue(field)"
							type="textarea"
							:rows="2"
							:placeholder="i18n.baseText(fixedPlaceholderKey(field.type))"
							:disabled="drafting || busy"
							:aria-invalid="inputErrors[field.name] ? 'true' : undefined"
							:aria-describedby="inputErrors[field.name] ? inputErrorId(index) : undefined"
							:class="$style.resizable"
							data-test-id="mcp-tool-dialog-input-fixed-value"
							@update:model-value="emit('update-fixed-raw', field, String($event))"
						/>
						<N8nInput
							v-else
							:id="fixedValueId(index)"
							:model-value="fixedDisplayValue(field)"
							type="text"
							:inputmode="field.type === 'number' ? 'decimal' : undefined"
							:placeholder="i18n.baseText(fixedPlaceholderKey(field.type))"
							:disabled="drafting || busy"
							:aria-invalid="inputErrors[field.name] ? 'true' : undefined"
							:aria-describedby="inputErrors[field.name] ? inputErrorId(index) : undefined"
							data-test-id="mcp-tool-dialog-input-fixed-value"
							@update:model-value="emit('update-fixed-raw', field, String($event))"
						/>
						<N8nText
							v-if="inputErrors[field.name]"
							:id="inputErrorId(index)"
							tag="p"
							size="small"
							color="danger"
							data-test-id="mcp-tool-dialog-input-fixed-error"
						>
							{{ inputErrors[field.name] }}
						</N8nText>
					</template>
					<N8nText
						v-else
						tag="p"
						size="small"
						:color="readonlyFixedText(field) !== null ? 'text-dark' : 'text-light'"
						:class="$style.readonlyValue"
						data-test-id="mcp-tool-dialog-input-fixed-readonly"
					>
						{{
							readonlyFixedText(field) ??
							i18n.baseText('mcpServers.tools.modal.inputs.fixedValueEmpty')
						}}
					</N8nText>
				</template>
			</div>
		</div>
	</section>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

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

.errorRow {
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

.input {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	padding: var(--spacing--xs);

	& + & {
		border-top: var(--border);
	}
}

.inputHeader {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.fieldName {
	min-width: 0;
	@include utils.utils-ellipsis;
}

.fieldLabel {
	min-width: 0;
	@include utils.utils-ellipsis;
}

.headerControls {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	flex: none;
	margin-inline-start: auto;
}

.required {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.requiredLabel {
	cursor: pointer;
}

.subLabel {
	margin-top: var(--spacing--3xs);
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--medium);
	color: var(--text-color--subtle);
}

.booleanRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.textareaSpinner {
	margin-block-start: var(--spacing--xs);
	margin-inline-end: var(--spacing--xs);
}

.resizable :global(textarea) {
	resize: vertical;
}

.readonlyValue {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.inputFooter {
	display: flex;
	justify-content: flex-end;
}
</style>
