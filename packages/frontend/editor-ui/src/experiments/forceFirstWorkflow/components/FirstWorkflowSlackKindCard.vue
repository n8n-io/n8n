<script lang="ts" setup>
import { N8nButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { SlackTarget } from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';

const emit = defineEmits<{ select: [kind: SlackTarget['kind']]; skip: [] }>();

const i18n = useI18n();
</script>

<template>
	<section :class="$style.card" data-test-id="first-workflow-slack-kind">
		<!-- Raw buttons: each row holds a title and a description, which N8nButton cannot hold. -->
		<button
			type="button"
			:class="$style.row"
			data-test-id="first-workflow-slack-kind-user"
			@click="emit('select', 'user')"
		>
			<N8nText bold>{{ i18n.baseText('experiments.forceFirstWorkflow.slackKind.user') }}</N8nText>
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('experiments.forceFirstWorkflow.slackKind.user.description') }}
			</N8nText>
		</button>

		<button
			type="button"
			:class="$style.row"
			data-test-id="first-workflow-slack-kind-channel"
			@click="emit('select', 'channel')"
		>
			<N8nText bold>
				{{ i18n.baseText('experiments.forceFirstWorkflow.slackKind.channel') }}
			</N8nText>
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('experiments.forceFirstWorkflow.slackKind.channel.description') }}
			</N8nText>
		</button>

		<N8nButton
			variant="ghost"
			:label="i18n.baseText('experiments.forceFirstWorkflow.connect.skip')"
			:class="$style.skip"
			data-test-id="first-workflow-slack-kind-skip"
			data-attr="first-workflow-slack-kind-skip"
			@click="emit('skip')"
		/>
	</section>
</template>

<style lang="scss" module>
// Like the questions, space above the block separates it from the step before.
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding-top: var(--spacing--md);
}

.row {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	font: inherit;
	text-align: start;
	cursor: pointer;
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius);
	transition: border-color var(--duration--snappy) var(--easing--ease-out);

	// Same states as the options of the questions.
	@media (hover: hover) {
		&:hover {
			border-color: var(--border-color--strong);
		}
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
		border-color: var(--focus--border-color);
	}
}

.skip {
	align-self: center;
}
</style>
