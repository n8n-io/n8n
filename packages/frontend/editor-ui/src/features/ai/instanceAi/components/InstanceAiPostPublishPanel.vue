<script setup lang="ts">
/**
 * Offered in place of the composer after the agent publishes a workflow. Styled
 * like the single-choice rows of `InstanceAiQuestions`.
 */
import { N8nCard, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const emit = defineEmits<{
	setUpSelfHealing: [];
	setUpErrorNotifications: [];
	continueChatting: [];
}>();

const i18n = useI18n();

const options = [
	{
		id: 'self-healing',
		title: i18n.baseText('instanceAi.postPublish.selfHealing.title'),
		description: i18n.baseText('instanceAi.postPublish.selfHealing.description'),
		select: () => emit('setUpSelfHealing'),
	},
	{
		id: 'error-notifications',
		title: i18n.baseText('instanceAi.postPublish.errorNotifications.title'),
		description: i18n.baseText('instanceAi.postPublish.errorNotifications.description'),
		select: () => emit('setUpErrorNotifications'),
	},
	{
		id: 'continue',
		title: i18n.baseText('instanceAi.postPublish.continue.title'),
		description: i18n.baseText('instanceAi.postPublish.continue.description'),
		select: () => emit('continueChatting'),
	},
];
</script>

<template>
	<N8nCard :class="$style.card" data-test-id="instance-ai-post-publish-panel">
		<div :class="$style.body">
			<N8nText tag="p" bold :class="$style.title">
				{{ i18n.baseText('instanceAi.postPublish.title') }}
			</N8nText>
			<div :class="$style.options">
				<!-- Raw button: the row layout matches InstanceAiQuestions, which N8nButton cannot render. -->
				<button
					v-for="(option, idx) in options"
					:key="option.id"
					type="button"
					:class="$style.optionRow"
					:data-test-id="`instance-ai-post-publish-${option.id}`"
					:data-attr="`instance-ai-post-publish-${option.id}`"
					@click="option.select"
				>
					<span :class="$style.numberBadge">{{ idx + 1 }}</span>
					<span :class="$style.optionText">
						<span :class="$style.optionLabel">{{ option.title }}</span>
						<span :class="$style.optionDescription">{{ option.description }}</span>
					</span>
					<span :class="$style.arrowIndicator">
						<N8nIcon
							:class="$style.arrowIcon"
							icon="arrow-right"
							size="large"
							:stroke-width="2.5"
						/>
					</span>
				</button>
			</div>
		</div>
	</N8nCard>
</template>

<style lang="scss" module>
@use '../../shared/styles/question-option-rows' as questionOptions;

.card {
	@include questionOptions.card;
}

.body {
	padding: var(--spacing--sm) var(--spacing--xs);
}

.title {
	margin-bottom: var(--spacing--xs);
}

.options {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.optionRow {
	@include questionOptions.option-button-row;

	&:hover .arrowIndicator,
	&:focus-visible .arrowIndicator {
		visibility: visible;
	}
}

.numberBadge {
	@include questionOptions.number-badge;
}

.optionText {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.optionLabel {
	@include questionOptions.option-label;
}

.optionDescription {
	@include questionOptions.option-description;
}

.arrowIndicator {
	@include questionOptions.arrow-indicator;
}

.arrowIcon {
	width: var(--spacing--sm);
	height: var(--spacing--sm);
}
</style>
