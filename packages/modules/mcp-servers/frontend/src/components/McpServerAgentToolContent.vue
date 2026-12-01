<script setup lang="ts">
import type { McpServerToolDetailResponse, McpServerToolResponse } from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nLink,
	N8nLoading,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { brokenReasonText } from '../utils/tool-broken-reason';
import McpServerToolDescriptionField from './McpServerToolDescriptionField.vue';

const props = defineProps<{
	tool: McpServerToolResponse;
	detail: McpServerToolDetailResponse | null;
	detailLoading: boolean;
	detailError: boolean;
	canUpdate: boolean;
	showGenerate: boolean;
	drafting: boolean;
	generatingDescription: boolean;
	busy?: boolean;
	agentHref: string | null;
}>();

const description = defineModel<string>('description', { required: true });

const emit = defineEmits<{
	'generate-description': [];
	'retry-detail': [];
}>();

const i18n = useI18n();

const brokenText = computed(() => brokenReasonText(props.tool));
const canOpenAgent = computed(
	() =>
		Boolean(props.agentHref) &&
		props.tool.brokenReason !== 'deleted' &&
		props.tool.brokenReason !== 'moved',
);
const sourceText = computed(() =>
	props.detail?.sourceName
		? i18n.baseText('mcpServers.tools.modal.fromAgent', {
				interpolate: { name: props.detail.sourceName },
			})
		: i18n.baseText('mcpServers.tools.row.fromAgent'),
);
const showInstructions = computed(
	() => props.detailLoading || props.detailError || Boolean(props.detail?.sourceName),
);
const instructions = computed(() => props.detail?.agentInstructions?.trim() ?? '');
const missingInstructionsText = computed(() =>
	props.tool.brokenReason === 'not_published'
		? i18n.baseText('mcpServers.tools.modal.instructions.notPublished')
		: i18n.baseText('mcpServers.tools.modal.instructions.empty'),
);
</script>

<template>
	<div :class="$style.container">
		<N8nCallout v-if="brokenText" theme="warning" data-test-id="mcp-tool-dialog-broken-callout">
			{{ brokenText }}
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
					:class="$style.preWrap"
					data-test-id="mcp-tool-dialog-description-readonly"
				>
					{{ tool.description || i18n.baseText('mcpServers.tools.row.noDescription') }}
				</N8nText>
			</div>
		</template>

		<div v-if="canOpenAgent" :class="$style.sourceLine" data-test-id="mcp-tool-dialog-source">
			<N8nText size="small" color="text-light" :class="$style.sourceLabel">
				{{ sourceText }}
			</N8nText>
			<N8nLink
				:to="agentHref!"
				new-window
				size="small"
				:class="$style.openAgent"
				data-test-id="mcp-tool-dialog-source-link"
				data-attr="mcp-tool-dialog-open-agent"
			>
				{{ i18n.baseText('mcpServers.tools.modal.openAgent') }}
				<N8nIcon icon="external-link" size="xsmall" />
			</N8nLink>
		</div>

		<section
			v-if="showInstructions"
			:class="$style.section"
			data-test-id="mcp-tool-dialog-instructions"
		>
			<N8nText tag="h4" size="small" bold>
				{{ i18n.baseText('mcpServers.tools.modal.instructions.title') }}
			</N8nText>
			<N8nText tag="p" size="small" color="text-light">
				{{ i18n.baseText('mcpServers.tools.modal.instructions.hint') }}
			</N8nText>
			<N8nLoading v-if="detailLoading" :rows="3" />
			<div
				v-else-if="detailError"
				:class="$style.errorRow"
				data-test-id="mcp-tool-dialog-detail-error"
			>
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
				v-else-if="instructions"
				tag="div"
				size="small"
				:class="[$style.instructions, $style.preWrap]"
				tabindex="0"
				role="region"
				:aria-label="i18n.baseText('mcpServers.tools.modal.instructions.title')"
				data-test-id="mcp-tool-dialog-instructions-text"
			>
				{{ instructions }}
			</N8nText>
			<N8nText
				v-else
				tag="p"
				size="small"
				color="text-light"
				data-test-id="mcp-tool-dialog-instructions-missing"
			>
				{{ missingInstructionsText }}
			</N8nText>
		</section>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;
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

.openAgent {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	flex-shrink: 0;
}

.errorRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.preWrap {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.instructions {
	min-height: var(--spacing--2xl);
	max-height: 40vh;
	overflow-y: auto;
	resize: vertical;
	@include scrollbar-mixins.scroll-bar;
	padding: var(--spacing--2xs) var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--subtle);
}
</style>
