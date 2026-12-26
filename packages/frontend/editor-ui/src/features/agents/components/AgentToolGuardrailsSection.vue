<script setup lang="ts">
import type {
	AgentConfigValidationIssue,
	AgentHitlConfiguration,
	AgentModelGuardrailConfig,
	AgentToolGuardrailConfig,
	AgentToolGuardrailKind,
} from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, toValue, type MaybeRefOrGetter } from 'vue';

import { useAgentCapabilityIssueMessages } from '../composables/useAgentCapabilityIssueMessages';
import type { AgentJsonToolRef } from '../types';
import { guardrailDisplayName, guardrailNamesTool } from '../utils/guardrails';
import type { AgentHitlContext } from './agent-hitl.types';
import AgentChipButton from './AgentChipButton.vue';
import AgentGuardrailAddMenu from './AgentGuardrailAddMenu.vue';

/**
 * What the host needs to open the guardrail modal that replaces this one.
 * `guardrail` null means create, with `kind` preselected.
 */
export interface OpenGuardrailRequest {
	guardrail: AgentToolGuardrailConfig | null;
	kind?: AgentToolGuardrailKind;
}

/**
 * Guardrails wiring for a tool-config modal. Getters keep the chips live: a
 * guardrail saved from this modal flows straight into the host's config and
 * back into the list without reopening the tool.
 */
export interface ToolGuardrailsWiring {
	getGuardrails: () => AgentToolGuardrailConfig[];
	/** The agent's model-call guardrails, so a paired edit reaches both sides. */
	getModelGuardrails?: () => AgentModelGuardrailConfig[];
	getTools: () => AgentJsonToolRef[];
	onUpdateGuardrails: (tools: AgentToolGuardrailConfig[]) => void;
	/** Write both lists in one update; preferred when the caller owns both. */
	onUpdateAllGuardrails?: (guardrails: {
		tools: AgentToolGuardrailConfig[];
		main: AgentModelGuardrailConfig[];
	}) => void;
	/** The agent's human-review configurations, for the `approval` response target. */
	getApprovalConfigurations?: () => AgentHitlConfiguration[];
	/** Write access to the agent's configurations, for the modal's add-reviewer flow. */
	getApprovalContext?: () => AgentHitlContext | undefined;
	/** The agent's project: the check workflow picker lists its workflows. */
	getProjectId?: () => string | undefined;
	/** The agent that owns the guardrails, for telemetry. */
	getAgentId?: () => string | undefined;
	validationIssues?: MaybeRefOrGetter<AgentConfigValidationIssue[]>;
	disabled?: MaybeRefOrGetter<boolean>;
}

const props = withDefaults(
	defineProps<{
		toolRef: AgentJsonToolRef;
		getGuardrails: () => AgentToolGuardrailConfig[];
		getTools: () => AgentJsonToolRef[];
		onUpdateGuardrails: (tools: AgentToolGuardrailConfig[]) => void;
		validationIssues?: MaybeRefOrGetter<AgentConfigValidationIssue[]>;
		disabled?: MaybeRefOrGetter<boolean>;
	}>(),
	{
		disabled: false,
	},
);

const emit = defineEmits<{
	'open-guardrail': [request: OpenGuardrailRequest];
}>();

const i18n = useI18n();

/** Live, so a lock that starts while the modal is open still locks the section. */
const isDisabled = computed(() => toValue(props.disabled));

const guardrails = computed(() => props.getGuardrails());
/** Guardrails that name this tool in their `tools` list. */
const toolGuardrails = computed(() =>
	guardrails.value.filter((guardrail) => guardrailNamesTool(guardrail, props.toolRef)),
);
/** Guardrails without a `tools` list cover this tool too, but are not specific to it. */
const wildcardGuardrails = computed(() => guardrails.value.filter((guardrail) => !guardrail.tools));

const { groupIssueMessages } = useAgentCapabilityIssueMessages(
	() => toValue(props.validationIssues) ?? [],
);
const guardrailIssueMessages = computed(() =>
	groupIssueMessages('guardrail', (issue) => issue.capability.id),
);

const hasChips = computed(() => toolGuardrails.value.length + wildcardGuardrails.value.length > 0);

function issueReasons(guardrail: AgentToolGuardrailConfig): string[] {
	return guardrailIssueMessages.value.get(guardrail.id) ?? [];
}

function onAddSelect(kind: AgentToolGuardrailKind) {
	if (isDisabled.value) return;
	emit('open-guardrail', { guardrail: null, kind });
}

function onOpenGuardrail(guardrail: AgentToolGuardrailConfig) {
	if (isDisabled.value) return;
	emit('open-guardrail', { guardrail });
}
</script>

<template>
	<div :class="$style.section" data-testid="agent-tool-guardrails-section">
		<div :class="$style.heading">
			<N8nText bold>{{ i18n.baseText('agents.builder.guardrails.title') }}</N8nText>
			<N8nText size="small" :class="$style.description">
				{{ i18n.baseText('agents.builder.guardrails.description') }}
			</N8nText>
		</div>
		<div :class="$style.box" data-testid="agent-tool-guardrails-chips">
			<div :class="$style.chips">
				<div v-for="guardrail in toolGuardrails" :key="guardrail.id" :class="$style.chipGroup">
					<AgentChipButton
						:disabled="isDisabled"
						:invalid="issueReasons(guardrail).length > 0"
						:invalid-reasons="issueReasons(guardrail)"
						data-testid="agent-tool-guardrails-chip"
						@click="onOpenGuardrail(guardrail)"
					>
						<span :class="$style.chipLabel">
							<span :class="$style.chipName">{{ guardrailDisplayName(guardrail, i18n) }}</span>
						</span>
					</AgentChipButton>
				</div>
				<div v-for="guardrail in wildcardGuardrails" :key="guardrail.id" :class="$style.chipGroup">
					<AgentChipButton
						:disabled="isDisabled"
						:invalid="issueReasons(guardrail).length > 0"
						:invalid-reasons="issueReasons(guardrail)"
						data-testid="agent-tool-guardrails-wildcard-chip"
						@click="onOpenGuardrail(guardrail)"
					>
						<span :class="$style.chipLabel">
							<span :class="$style.chipName">{{ guardrailDisplayName(guardrail, i18n) }}</span>
							<span :class="$style.chipMeta">
								{{ i18n.baseText('agents.builder.guardrails.chip.allToolsSuffix') }}
							</span>
						</span>
					</AgentChipButton>
				</div>

				<AgentGuardrailAddMenu
					test-id="agent-tool-guardrails-add"
					:icon-only="hasChips"
					:disabled="isDisabled"
					@select="onAddSelect"
				/>
			</div>
		</div>
	</div>
</template>

<style module lang="scss">
.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm) var(--spacing--md);
	border: var(--border);
	border-radius: var(--radius--xs);
	width: 100%;
}

.heading {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.description {
	color: var(--text-color--subtler);
}

.box {
	display: flex;
}

.chips {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--3xs);
	min-width: 0;
	width: 100%;
}

.chipGroup {
	display: inline-flex;
	align-items: center;
	flex-wrap: nowrap;
	min-width: 0;
	max-width: min(var(--spacing--5xl), 100%);

	> button {
		width: 100%;
	}
}

.chipLabel {
	display: inline-flex;
	align-items: baseline;
	gap: var(--spacing--4xs);
	min-width: 0;
	max-width: 100%;
}

.chipName {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.chipMeta {
	flex-shrink: 0;
	color: var(--text-color--subtler);
	font-size: var(--font-size--xs);
	font-weight: var(--font-weight--normal);
	white-space: nowrap;
}
</style>
