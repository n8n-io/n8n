<script setup lang="ts">
import type { AgentTestScenario } from '@n8n/api-types';
import { N8nIcon, N8nSpinner, N8nTag, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import {
	canGenerateTestScenarios,
	useAgentTestScenarios,
} from '@/features/agents/composables/useAgentTestScenarios';
import type { AgentJsonConfig } from '@/features/agents/types';

import {
	DEFAULT_AGENT_TEST_SIMULATION_BACKEND,
	type AgentTestSimulationBackend,
} from './testSimulationBackend';

const props = withDefaults(
	defineProps<{
		agentConfig: AgentJsonConfig | null;
		projectId: string;
		agentId: string;
		/** Identifies the saved agent version. Scenarios are cached for each version. */
		versionKey?: string | null;
		beforeGenerate?: () => Promise<void> | void;
		/** Selects the intro text. */
		simulationBackend?: AgentTestSimulationBackend;
	}>(),
	{
		versionKey: null,
		beforeGenerate: undefined,
		simulationBackend: DEFAULT_AGENT_TEST_SIMULATION_BACKEND,
	},
);

const emit = defineEmits<{
	'select-prompt': [prompt: string];
}>();

const i18n = useI18n();

const { state, scenarios, load } = useAgentTestScenarios({
	projectId: () => props.projectId,
	agentId: () => props.agentId,
	versionKey: () => props.versionKey,
	canGenerate: () => canGenerateTestScenarios(props.agentConfig),
	beforeGenerate: async () => await props.beforeGenerate?.(),
});

// Generate as soon as the empty state shows, so the cards are ready by the time the user reads the intro.
void load();

const introDescription = computed(() =>
	props.simulationBackend === 'llm-mock'
		? i18n.baseText('agents.testRun.holdReplay.emptyState.intro.llmMock')
		: i18n.baseText('agents.testRun.holdReplay.emptyState.intro.gym'),
);

const starters = computed(() => [
	i18n.baseText('agents.testRun.holdReplay.emptyState.defaultStarter.summarize'),
	i18n.baseText('agents.testRun.holdReplay.emptyState.defaultStarter.draft'),
]);

const showStarters = computed(() => state.value === 'failed' || state.value === 'unavailable');

function channelLabel(scenario: AgentTestScenario): string | undefined {
	return scenario.source?.type === 'channel' ? scenario.source.label : undefined;
}
</script>

<template>
	<div :class="$style.emptyState" data-testid="agent-test-run-empty-state">
		<div :class="$style.content">
			<section :class="$style.intro" data-testid="agent-test-run-intro">
				<N8nIcon icon="shield-check" size="medium" :class="$style.introIcon" aria-hidden="true" />
				<div :class="$style.introText">
					<N8nText tag="p" size="small" bold color="text-dark" :class="$style.introTitle">
						{{ i18n.baseText('agents.testRun.holdReplay.emptyState.intro.title') }}
					</N8nText>
					<N8nText
						tag="p"
						size="small"
						color="text-base"
						:class="$style.introDescription"
						data-testid="agent-test-run-intro-description"
					>
						{{ introDescription }}
					</N8nText>
				</div>
			</section>

			<N8nText tag="p" size="small" color="text-base" :class="$style.scenariosTitle">
				{{ i18n.baseText('agents.testRun.holdReplay.emptyState.scenarios.title') }}
			</N8nText>

			<div
				v-if="state === 'idle' || state === 'loading'"
				:class="$style.loading"
				role="status"
				data-testid="agent-test-run-scenarios-loading"
			>
				<N8nSpinner size="small" aria-hidden="true" />
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('agents.testRun.holdReplay.emptyState.scenarios.loading') }}
				</N8nText>
			</div>

			<div
				v-else-if="state === 'ready'"
				:class="$style.cards"
				data-testid="agent-test-run-scenario-cards"
			>
				<button
					v-for="(scenario, index) in scenarios"
					:key="`${index}-${scenario.prompt}`"
					type="button"
					:class="$style.card"
					data-testid="agent-test-run-scenario-card"
					data-attr="agent-test-run-scenario-card"
					@click="emit('select-prompt', scenario.prompt)"
				>
					<N8nTag
						v-if="channelLabel(scenario)"
						:text="channelLabel(scenario) ?? ''"
						:clickable="false"
						:class="$style.cardSource"
						data-testid="agent-test-run-scenario-source"
					/>
					<span :class="$style.cardPrompt">{{ scenario.prompt }}</span>
				</button>
			</div>

			<div
				v-else-if="showStarters"
				:class="$style.chips"
				data-testid="agent-test-run-starter-chips"
			>
				<button
					v-for="(prompt, index) in starters"
					:key="`${index}-${prompt}`"
					type="button"
					:class="$style.chip"
					data-testid="agent-test-run-starter-chip"
					data-attr="agent-test-run-starter-chip"
					@click="emit('select-prompt', prompt)"
				>
					{{ prompt }}
				</button>
			</div>
		</div>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/motion';

/* The free space stays above. The intro and the scenarios sit by the composer. */
.emptyState {
	display: flex;
	flex: 1;
	flex-direction: column;
	justify-content: flex-end;
	min-height: 100%;
	padding: var(--spacing--lg) var(--spacing--sm) var(--spacing--xs);
	box-sizing: border-box;
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);

	> * {
		@include motion.fade-in-up;
		animation-fill-mode: backwards;
	}
}

.intro {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius--sm);
	background: var(--background--subtle);
}

.introIcon {
	flex-shrink: 0;
	margin-top: var(--spacing--5xs);
	color: var(--text-color--subtle);
}

.introText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

.introTitle,
.introDescription,
.scenariosTitle {
	margin: 0;
}

.scenariosTitle {
	padding-top: var(--spacing--2xs);
}

.loading {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--md);
}

.cards {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
	gap: var(--spacing--2xs);
}

.card {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--3xs);
	min-width: 0;
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius--sm);
	background: var(--background--surface);
	color: var(--text-color);
	font: inherit;
	font-size: var(--font-size--sm);
	line-height: var(--line-height--lg);
	text-align: start;
	cursor: pointer;
	transition: background-color var(--duration--snappy) var(--easing--ease-out);

	&:hover {
		background: var(--background--hover);
	}

	&:active {
		background: var(--background--active);
	}

	@include focus.focus-visible-ring-offset;
}

.cardSource {
	max-width: 100%;
}

.cardPrompt {
	overflow-wrap: anywhere;
}

.chips {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}

.chip {
	max-width: 100%;
	padding: var(--spacing--3xs) var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--full);
	background: var(--background--surface);
	color: var(--text-color);
	font: inherit;
	font-size: var(--font-size--xs);
	line-height: var(--line-height--md);
	text-align: start;
	cursor: pointer;
	transition: background-color var(--duration--snappy) var(--easing--ease-out);

	&:hover {
		background: var(--background--hover);
	}

	&:active {
		background: var(--background--active);
	}

	@include focus.focus-visible-ring-offset;
}

@media (prefers-reduced-motion: reduce) {
	.content > * {
		animation: none;
	}

	.card,
	.chip {
		transition: none;
	}
}
</style>
