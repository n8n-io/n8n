<script lang="ts" setup>
import { ref } from 'vue';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useNumberKeyChoice } from '@/experiments/forceFirstWorkflow/composables/useNumberKeyChoice';
import type { SlackTarget } from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';

const props = defineProps<{
	/** The answer given before. It stays chosen, like the answers of the questions. */
	selected?: SlackTarget['kind'];
	/** The step the user answers now. Only it takes the number keys. */
	active?: boolean;
	locked?: boolean;
}>();

const emit = defineEmits<{ select: [kind: SlackTarget['kind']] }>();

const i18n = useI18n();
const card = ref<HTMLElement>();

const options: Array<{
	kind: SlackTarget['kind'];
	labelKey: BaseTextKey;
	descriptionKey: BaseTextKey;
}> = [
	{
		kind: 'user',
		labelKey: 'experiments.forceFirstWorkflow.slackKind.user',
		descriptionKey: 'experiments.forceFirstWorkflow.slackKind.user.description',
	},
	{
		kind: 'channel',
		labelKey: 'experiments.forceFirstWorkflow.slackKind.channel',
		descriptionKey: 'experiments.forceFirstWorkflow.slackKind.channel.description',
	},
];

function choose(kind: SlackTarget['kind']) {
	if (props.locked || kind === props.selected) return;
	emit('select', kind);
}

useNumberKeyChoice(
	card,
	(position) => {
		const option = options[position];
		if (option) choose(option.kind);
	},
	() => props.active === true,
);
</script>

<template>
	<section ref="card" :class="$style.card" data-test-id="first-workflow-slack-kind">
		<h2 :class="$style.title">
			{{ i18n.baseText('experiments.forceFirstWorkflow.slackKind.prompt') }}
		</h2>

		<div
			:class="$style.options"
			role="group"
			:aria-label="i18n.baseText('experiments.forceFirstWorkflow.slackKind.prompt')"
		>
			<!-- Raw buttons: each option holds a title and a description, which N8nButton cannot hold. -->
			<button
				v-for="(option, position) in options"
				:key="option.kind"
				type="button"
				:class="[$style.option, selected === option.kind && $style.optionSelected]"
				:aria-pressed="selected === option.kind"
				:aria-keyshortcuts="String(position + 1)"
				:disabled="locked"
				:data-test-id="`first-workflow-slack-kind-${option.kind}`"
				:data-attr="`first-workflow-slack-kind-${option.kind}`"
				@click="choose(option.kind)"
			>
				<span :class="$style.optionText">
					<span :class="$style.optionLabel">{{ i18n.baseText(option.labelKey) }}</span>
					<span :class="$style.description">{{ i18n.baseText(option.descriptionKey) }}</span>
				</span>
			</button>
		</div>
	</section>
</template>

<style lang="scss" module>
@use '@/experiments/forceFirstWorkflow/styles/step';

.card {
	@include step.step;
}

.title {
	@include step.title;
}

.options {
	display: grid;
	gap: var(--spacing--4xs);
}

.option {
	@include step.option;
}

.optionSelected {
	@include step.option-selected;
}

// Like the questions, the other choice steps back after an answer.
.options:has(.optionSelected) > .option:not(.optionSelected, :hover, :focus-visible) {
	opacity: 0.6;
}

.optionText {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.optionLabel {
	font-weight: var(--font-weight--medium);
}

.description {
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
}
</style>
