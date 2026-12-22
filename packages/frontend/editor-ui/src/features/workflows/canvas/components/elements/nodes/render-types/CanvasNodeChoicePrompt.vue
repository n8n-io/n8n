<script setup lang="ts">
// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import ClaudeEntryPoint from '@/experiments/surfaceMcpToClaudeTrialUsers/McpDiscoveryEntry.vue';
import { useMcpDiscovery } from '@/experiments/surfaceMcpToClaudeTrialUsers/useMcpDiscovery';
// EOF Experiment cleanup
// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
import McpTrialEntry from '@/experiments/surfaceMcpToTrialUsers/components/McpTrialEntry.vue';
import { useMcpTrialStore } from '@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store';
// EOF Experiment cleanup
// Experiment cleanup (158_build_manually_by_default)
import { useBuildManuallyByDefaultStore } from '@/experiments/buildManuallyByDefault/stores/buildManuallyByDefault.store';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
// EOF Experiment cleanup

import { NODE_CREATOR_OPEN_SOURCES } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	isExtraTemplateLinksExperimentEnabled,
	TemplateClickSource,
	trackTemplatesClick,
} from '@/experiments/utils';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import { useChatPanelStore } from '@/features/ai/assistant/chatPanel.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useTemplatesStore } from '@/features/workflows/templates/templates.store';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { N8nIcon, N8nLink } from '@n8n/design-system';
import { useAssistantStore } from '@/features/ai/assistant/assistant.store';
import { useEditorContext } from '@/app/composables/useEditorContext';
import { useWorkflowId } from '@/app/composables/useWorkflowId';
import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';

// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
const { showMcpDiscovery } = useMcpDiscovery();
// EOF Experiment cleanup
// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
const mcpTrial = useMcpTrialStore();
// EOF Experiment cleanup
const nodeCreatorStore = useNodeCreatorStore();
const chatPanelStore = useChatPanelStore();
const i18n = useI18n();
const settingsStore = useSettingsStore();
const templatesStore = useTemplatesStore();
const router = useRouter();
const assistantStore = useAssistantStore();
const workflowId = useWorkflowId();

const isChatWindowOpen = computed(
	() => chatPanelStore.isOpen && chatPanelStore.isBuilderModeActive,
);

// AI builder availability: the instance-wide flag ANDed with any per-editor
// host override. `instanceAi` is the new entry-point feature; when it's on, the
// "Build with AI" choice opens Instance AI (the host's capability decides what
// that does) and the legacy builder choice hides.
const { aiBuilder, instanceAi } = useEditorContext();
const instanceAiCapability = useInstanceAiEditorCapability();

// Experiment cleanup (158_build_manually_by_default)
// The composer arm replaces this tile with the composer at the bottom of the canvas. The
// composer needs a finished Assistant setup, so the tile stays until the setup is done.
const buildManuallyByDefaultStore = useBuildManuallyByDefaultStore();
const isInstanceAiReady = useInstanceAiReady();
// EOF Experiment cleanup

const showInstanceAiBuildWithAi = computed(
	() =>
		instanceAi.value &&
		!!instanceAiCapability.openWorkflow &&
		// Experiment cleanup (158_build_manually_by_default): remove this condition.
		!(buildManuallyByDefaultStore.isComposerVariant && isInstanceAiReady.value),
);
const showLegacyBuildWithAi = computed(() => aiBuilder.value && !instanceAi.value);

const templatesLinkEnabled = computed(() => {
	return isExtraTemplateLinksExperimentEnabled() && settingsStore.isTemplatesEnabled;
});

const onAddFirstStepClick = () => {
	if (nodeCreatorStore.isCreateNodeActive) {
		nodeCreatorStore.isCreateNodeActive = false;
	} else {
		nodeCreatorStore.openNodeCreatorForTriggerNodes(
			workflowId.value,
			NODE_CREATOR_OPEN_SOURCES.TRIGGER_PLACEHOLDER_BUTTON,
		);
	}
};

async function onInstanceAiBuildWithAIClick() {
	await instanceAiCapability.openWorkflow?.('canvas_choice_prompt');
}

async function onBuildWithAIClick() {
	assistantStore.trackUserOpenedAssistant({
		source: 'build_with_ai',
		task: 'placeholder',
		has_existing_session: !assistantStore.isSessionEnded,
		workflowId: workflowId.value,
	});
	await chatPanelStore.toggle({ mode: 'builder' });
}

async function onClickTemplatesLink() {
	trackTemplatesClick(TemplateClickSource.emptyWorkflowLink);
	if (templatesStore.hasCustomTemplatesHost) {
		await router.push({ name: VIEWS.TEMPLATES });
		return;
	}

	window.open(templatesStore.websiteTemplateRepositoryURL, '_blank');
}
</script>

<template>
	<div :class="$style.choicePrompt" data-test-id="canvas-choice-prompt" @click.stop @mousedown.stop>
		<!-- Add First Step Button -->
		<div :class="$style.option">
			<div
				:class="[
					$style.selectedButtonHighlight,
					{ [$style.highlighted]: nodeCreatorStore.isCreateNodeActive },
				]"
			>
				<button
					:class="$style.button"
					data-test-id="canvas-add-first-step-button"
					@mousedown.stop.prevent="onAddFirstStepClick"
				>
					<N8nIcon icon="plus" color="foreground-xdark" :size="40" />
				</button>
			</div>
			<p :class="$style.label">
				{{ i18n.baseText('nodeView.canvasAddButton.addFirstStep') }}
				<N8nLink
					v-if="templatesLinkEnabled"
					:underline="true"
					size="small"
					data-test-id="canvas-template-link"
					@click="onClickTemplatesLink"
				>
					{{ i18n.baseText('nodeView.templateLink') }}
				</N8nLink>
			</p>
		</div>

		<!-- Experiment cleanup (175_surface_mcp_to_trial_users_v2): remove the trial condition and component. -->
		<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users): keep the trial tile and divider. -->
		<template v-if="mcpTrial.shouldShowEntryPoints || showMcpDiscovery">
			<div :class="$style.orDivider">
				<span :class="$style.orText">{{ i18n.baseText('generic.or') }}</span>
			</div>
			<div :class="$style.option">
				<McpTrialEntry v-if="mcpTrial.shouldShowEntryPoints" surface="canvas" />
				<ClaudeEntryPoint v-else placement="canvas" />
			</div>
		</template>
		<!-- EOF Experiment cleanup -->
		<!-- Restore v-if on Build with AI when both MCP experiments end. -->
		<template v-else-if="showInstanceAiBuildWithAi || showLegacyBuildWithAi">
			<!-- Or Divider -->
			<div :class="$style.orDivider">
				<span :class="$style.orText">{{ i18n.baseText('generic.or') }}</span>
			</div>

			<!-- Build with AI Button -->
			<div :class="$style.option">
				<div :class="[$style.selectedButtonHighlight, { [$style.highlighted]: isChatWindowOpen }]">
					<!-- Instance AI hand-off (mimics the builder choice) -->
					<button
						v-if="showInstanceAiBuildWithAi"
						:class="[$style.button]"
						data-test-id="canvas-instance-ai-build-with-ai-button"
						@mousedown.stop.prevent="onInstanceAiBuildWithAIClick"
					>
						<N8nIcon icon="sparkles" color="foreground-xdark" :size="40" />
					</button>
					<!-- Legacy builder — only while Instance AI is off -->
					<button
						v-else
						:class="[$style.button]"
						data-test-id="canvas-build-with-ai-button"
						@mousedown.stop.prevent="onBuildWithAIClick"
					>
						<N8nIcon icon="sparkles" color="foreground-xdark" :size="40" />
					</button>
				</div>
				<p :class="$style.label">
					{{ i18n.baseText('aiAssistant.builder.canvasPrompt.buildWithAI') }}
				</p>
			</div>
		</template>
	</div>
</template>

<style lang="scss" module>
.choicePrompt {
	display: flex;
	flex-direction: row;
	align-items: flex-start;
	justify-content: center;
	gap: var(--spacing--lg);
}

.option {
	display: flex;
	flex-direction: column;
	align-items: center;
	width: 100px;
}

.button {
	background: var(--color--foreground--tint-2);
	border: 2px dashed var(--color--foreground--shade-2);
	border-radius: var(--radius--lg);
	padding: 0;

	min-width: 100px;
	min-height: 100px;
	cursor: pointer;
}

.selectedButtonHighlight {
	border-radius: var(--radius--lg);

	&.highlighted {
		box-shadow: 0 0 0 7px var(--canvas--color--selected);
	}
}

.label {
	width: max-content;
	font-weight: var(--font-weight--medium);
	font-size: var(--font-size--md);
	line-height: var(--line-height--xl);
	color: var(--color--text--shade-1);
	margin-top: var(--spacing--2xs);
	text-align: center;
	display: flex;
	flex-direction: column;
}

.orDivider {
	display: flex;
	align-items: center;
	justify-content: center;
	height: 100px;
	margin-bottom: calc(var(--line-height--xl) * 1em + var(--spacing--2xs));
}

.orText {
	font-size: var(--font-size--md);
	color: var(--color--text);
	font-weight: var(--font-weight--regular);
	padding: 0 var(--spacing--xs);
}
</style>
