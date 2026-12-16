<script lang="ts" setup>
import { N8nButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { SlackTarget } from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';

const emit = defineEmits<{ select: [kind: SlackTarget['kind']]; skip: [] }>();

const i18n = useI18n();
</script>

<template>
	<section :class="$style.card" data-test-id="first-workflow-slack-kind">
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
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm);
	background: var(--color--background--light-3);
	border: var(--border);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--light);
}

.row {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	background: var(--color--background--light-1);
	border: var(--border);
	border-radius: var(--radius);
	text-align: left;
	cursor: pointer;

	&:hover {
		border-color: var(--color--primary);
	}
}

.skip {
	align-self: center;
}
</style>
