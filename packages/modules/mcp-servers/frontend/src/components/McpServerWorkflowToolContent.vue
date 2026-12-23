<script setup lang="ts">
import type {
	McpServerToolAiInputSettings,
	McpServerToolDetailResponse,
	McpServerToolInputField,
	McpServerToolInputMode,
	McpServerToolInputSettings,
	McpServerToolResponse,
} from '@n8n/api-types';
import { N8nBadge, N8nCallout, N8nIcon, N8nLink, N8nSpinner, N8nText } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import McpServerToolDescriptionField from './McpServerToolDescriptionField.vue';
import McpServerToolInputsSection from './McpServerToolInputsSection.vue';

// Body of the tool modal for a workflow tool. "General": warning callout, description with
// Generate, and source workflow line with Open workflow. "Advanced": the Inputs section with the
// settings of each input, and the read-only Output section.
const props = defineProps<{
	tab: 'general' | 'advanced';
	tool: McpServerToolResponse;
	detail: McpServerToolDetailResponse | null;
	detailLoading: boolean;
	detailError: boolean;
	inputSettings: Record<string, McpServerToolInputSettings>;
	fixedRawValues: Record<string, string>;
	inputErrors: Record<string, string>;
	canUpdate: boolean;
	canUpdateInputs?: boolean;
	showGenerate: boolean;
	drafting: boolean;
	generatingDescription: boolean;
	/** The names of the inputs for which a "Generate" call runs. */
	generatingInputs: string[];
	busy?: boolean;
	workflowHref: string | null;
}>();

const description = defineModel<string>('description', { required: true });

const emit = defineEmits<{
	'generate-description': [];
	'generate-input': [name: string];
	'change-input-mode': [field: McpServerToolInputField, mode: McpServerToolInputMode];
	'update-ai-input': [name: string, change: Partial<Omit<McpServerToolAiInputSettings, 'mode'>>];
	'update-fixed-raw': [field: McpServerToolInputField, raw: string];
	'update-fixed-boolean': [name: string, value: boolean];
	'retry-detail': [];
}>();

const i18n = useI18n();

const canOpenWorkflow = computed(
	() =>
		Boolean(props.workflowHref) &&
		props.tool.brokenReason !== 'deleted' &&
		props.tool.brokenReason !== 'moved',
);
const sourceText = computed(() =>
	props.detail?.sourceName
		? i18n.baseText('mcpServers.tools.modal.fromWorkflow', {
				interpolate: { name: props.detail.sourceName },
			})
		: i18n.baseText('mcpServers.tools.row.fromWorkflow'),
);
const inputs = computed(() => props.detail?.inputs ?? []);
const outputs = computed(() => props.detail?.outputs ?? null);
const containerRef = ref<HTMLElement | null>(null);

function focusFirstInvalidInput() {
	containerRef.value?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
}

defineExpose({ focusFirstInvalidInput });
</script>

<template>
	<div ref="containerRef" :class="$style.container">
		<template v-if="tab === 'general'">
			<N8nCallout
				v-if="tool.brokenReason"
				theme="warning"
				data-test-id="mcp-tool-dialog-broken-callout"
			>
				{{ i18n.baseText(`mcpServers.tools.broken.callout.${tool.brokenReason}`) }}
			</N8nCallout>

			<div v-if="drafting" :class="$style.drafting" data-test-id="mcp-tool-dialog-drafting">
				<N8nSpinner size="small" />
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.tools.row.drafting') }}
				</N8nText>
			</div>

			<template v-else>
				<McpServerToolDescriptionField
					v-if="canUpdate"
					v-model="description"
					:disabled="busy"
					:generating="generatingDescription"
					:can-generate="showGenerate"
					warn-when-empty
					test-id-prefix="mcp-tool-dialog"
					@generate="emit('generate-description')"
				/>

				<div v-else :class="$style.section">
					<N8nText tag="p" size="small" bold>
						{{ i18n.baseText('mcpServers.tools.row.description') }}
					</N8nText>
					<N8nText
						tag="p"
						size="small"
						:color="tool.description ? 'text-dark' : 'text-light'"
						:class="$style.readonlyDescription"
						data-test-id="mcp-tool-dialog-description-readonly"
					>
						{{ tool.description || i18n.baseText('mcpServers.tools.row.noDescription') }}
					</N8nText>
				</div>
			</template>

			<div v-if="canOpenWorkflow" :class="$style.sourceLine" data-test-id="mcp-tool-dialog-source">
				<N8nText size="small" color="text-light" :class="$style.sourceLabel">
					{{ sourceText }}
				</N8nText>
				<N8nLink
					:to="workflowHref!"
					new-window
					size="small"
					:class="$style.openWorkflow"
					data-test-id="mcp-tool-dialog-source-link"
					data-attr="mcp-tool-dialog-open-workflow"
				>
					{{ i18n.baseText('mcpServers.tools.modal.openWorkflow') }}
					<N8nIcon icon="external-link" size="xsmall" />
				</N8nLink>
			</div>
		</template>

		<template v-else>
			<McpServerToolInputsSection
				:inputs="inputs"
				:settings="inputSettings"
				:fixed-raw-values="fixedRawValues"
				:input-errors="inputErrors"
				:loading="detailLoading"
				:error="detailError"
				:can-update="canUpdateInputs ?? canUpdate"
				:show-generate="showGenerate"
				:generating="generatingInputs"
				:drafting="drafting"
				:busy="busy"
				@change-mode="(field, mode) => emit('change-input-mode', field, mode)"
				@update-ai="(name, change) => emit('update-ai-input', name, change)"
				@update-fixed-raw="(field, raw) => emit('update-fixed-raw', field, raw)"
				@update-fixed-boolean="(name, value) => emit('update-fixed-boolean', name, value)"
				@generate="emit('generate-input', $event)"
				@retry-detail="emit('retry-detail')"
			/>

			<section
				v-if="!detailError"
				:class="$style.section"
				data-test-id="mcp-tool-dialog-outputs-section"
			>
				<N8nText tag="h4" size="small" bold>
					{{ i18n.baseText('mcpServers.tools.modal.outputs.title') }}
				</N8nText>
				<N8nText
					tag="p"
					size="small"
					color="text-light"
					data-test-id="mcp-tool-dialog-outputs-format"
				>
					{{ i18n.baseText('mcpServers.tools.modal.outputs.format') }}
				</N8nText>

				<N8nLoading v-if="detailLoading" :rows="2" data-test-id="mcp-tool-dialog-outputs-loading" />
				<N8nText
					v-else-if="outputs === null"
					size="small"
					color="text-light"
					data-test-id="mcp-tool-dialog-outputs-no-execution"
				>
					{{ i18n.baseText('mcpServers.tools.modal.outputs.noExecution') }}
				</N8nText>
				<N8nText
					v-else-if="outputs.length === 0"
					size="small"
					color="text-light"
					data-test-id="mcp-tool-dialog-outputs-empty"
				>
					{{ i18n.baseText('mcpServers.tools.modal.outputs.empty') }}
				</N8nText>
				<div v-else :class="$style.fieldList" role="list" data-test-id="mcp-tool-dialog-outputs">
					<div
						v-for="field in outputs"
						:key="field.name"
						role="listitem"
						:class="$style.fieldRow"
						data-test-id="mcp-tool-dialog-output-row"
					>
						<N8nText
							size="small"
							:class="$style.fieldName"
							data-test-id="mcp-tool-dialog-output-name"
						>
							{{ field.name }}
						</N8nText>
						<N8nBadge theme="tertiary" size="small" data-test-id="mcp-tool-dialog-output-type">
							{{ field.type }}
						</N8nBadge>
					</div>
				</div>
			</section>
		</template>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.drafting {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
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

.readonlyDescription {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.fieldList {
	display: flex;
	flex-direction: column;
	border: var(--border);
	border-radius: var(--radius);
}

.fieldRow {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	padding: var(--spacing--2xs) var(--spacing--xs);

	& + & {
		border-top: var(--border);
	}
}

.fieldName {
	font-family: var(--font-family--monospace);
	min-width: 0;
	@include utils.utils-ellipsis;
}
</style>
