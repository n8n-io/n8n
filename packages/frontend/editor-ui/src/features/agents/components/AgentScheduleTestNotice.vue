<script setup lang="ts">
import type { AgentConfigValidationIssue } from '@n8n/api-types';
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import AgentValidationTooltip from './AgentValidationTooltip.vue';

defineProps<{
	/** Why Preview cannot open now. Run again is disabled while it is set. */
	runAgainDisabledReason?: string;
	/** The problems that keep the agent from running, as the Test button lists them. */
	runAgainValidationIssues?: AgentConfigValidationIssue[];
	/** Run again is starting a new test. A second click does nothing. */
	runAgainLoading?: boolean;
}>();

const emit = defineEmits<{ 'run-again': []; chat: []; dismiss: [] }>();
const locale = useI18n();
</script>

<template>
	<div :class="$style.notice" role="status" data-testid="agent-schedule-test-notice">
		<N8nText size="small" color="text-light" :class="$style.text">
			<N8nIcon icon="calendar" size="small" aria-hidden="true" />
			{{ locale.baseText('agents.chat.scheduleTest.notice') }}
		</N8nText>
		<div :class="$style.actions">
			<AgentValidationTooltip
				:disabled="!runAgainDisabledReason"
				:fallback="runAgainDisabledReason ?? ''"
				action="preview"
				:issues="runAgainValidationIssues"
			>
				<N8nButton
					variant="outline"
					size="small"
					icon="flask-conical"
					:disabled="!!runAgainDisabledReason"
					focusable-when-disabled
					:loading="runAgainLoading"
					data-testid="agent-schedule-test-run-again"
					data-attr="agent-schedule-test-run-again"
					@click="emit('run-again')"
				>
					{{ locale.baseText('agents.chat.scheduleTest.runAgain') }}
				</N8nButton>
			</AgentValidationTooltip>
			<N8nButton
				variant="ghost"
				size="small"
				data-testid="agent-schedule-test-chat"
				data-attr="agent-schedule-test-chat"
				@click="emit('chat')"
			>
				{{ locale.baseText('agents.chat.scheduleTest.chat') }}
			</N8nButton>
			<N8nButton
				variant="ghost"
				size="small"
				data-testid="agent-schedule-test-dismiss"
				data-attr="agent-schedule-test-dismiss"
				@click="emit('dismiss')"
			>
				{{ locale.baseText('agents.chat.scheduleTest.dismiss') }}
			</N8nButton>
		</div>
	</div>
</template>

<style lang="scss" module>
.notice {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs) var(--spacing--xs);
	padding: var(--spacing--2xs) var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
}

.text {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--3xs);
}
</style>
