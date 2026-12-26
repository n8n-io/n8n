<script setup lang="ts">
/**
 * Thumbs up under a reply in the test chat: it adds the chat to Examples, or removes it, the same
 * as the thumbs up in Sessions. Only a builder who can edit the agent sees it, and only with the
 * model comparison flag on.
 */
import { useToast } from '@n8n/composables/useToast';
import { N8nIconButton, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, onMounted } from 'vue';

import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import { useAgentsModelComparisonFlag } from '@/features/agents/composables/useAgentsModelComparisonFlag';

const props = defineProps<{ projectId: string; agentId: string; sessionId: string }>();

const i18n = useI18n();
const toast = useToast();
const goldCasesStore = useAgentGoldCasesStore();
const isEvalsEnabled = useAgentsModelComparisonFlag();
const { canUpdate } = useAgentPermissions(() => props.projectId);

const visible = computed(() => isEvalsEnabled.value && canUpdate.value);
const isExample = computed(() => goldCasesStore.stateFor(props.sessionId) === 'gold');
const label = computed(() =>
	i18n.baseText(isExample.value ? 'agentChat.removeExample' : 'agentChat.markExample'),
);

onMounted(async () => {
	if (!visible.value) return;
	if (goldCasesStore.isLoadedFor(props.projectId, props.agentId)) return;
	try {
		await goldCasesStore.load(props.projectId, props.agentId);
	} catch {
		// Without the examples the button shows the chat as not marked.
	}
});

async function toggle() {
	try {
		await goldCasesStore.setState(
			props.projectId,
			props.agentId,
			props.sessionId,
			isExample.value ? 'rejected' : 'gold',
		);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentSessions.goldCase.error.title'));
	}
}
</script>

<template>
	<N8nTooltip v-if="visible" placement="bottom" :show-after="300" :content="label">
		<N8nIconButton
			variant="ghost"
			icon="thumbs-up"
			size="small"
			icon-size="medium"
			:class="[$style.button, { [$style.active]: isExample }]"
			:aria-label="label"
			:aria-pressed="isExample"
			data-test-id="agent-chat-mark-example"
			@click="toggle"
		/>
	</N8nTooltip>
</template>

<style module lang="scss">
// Quiet when off. An example gets a dark disc, as the thumbs up in Sessions, so the state does not
// depend on colour only.
.button {
	--button--color: var(--text-color--subtle);
}

// Two classes, so the disc wins over the ghost variant of the design system. Hover and press read
// their own background variables.
.button.active {
	--button--color: var(--text-color--inverse);
	--button--color--background: var(--background--inverse);
	--button--color--background-hover: var(--background--inverse);
	--button--color--background-active: var(--background--inverse);
	border-radius: var(--radius--full);
}
</style>
