<script setup lang="ts">
import { N8nButton, N8nCard, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useDocumentVisibility, useElementVisibility, whenever } from '@vueuse/core';
import { computed, ref, useTemplateRef } from 'vue';
import { useMcpTrialStore } from '@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store';

const props = defineProps<{ source: 'consent' | 'connected' | 'reopen' }>();
const trial = useMcpTrialStore();
const i18n = useI18n();
const prompt = computed(() => i18n.baseText('experiments.mcpTrial.prompt.text'));
const promptText = useTemplateRef<HTMLElement>('promptText');
const visible = useElementVisibility(promptText);
const tab = useDocumentVisibility();
const copyState = ref<'ready' | 'copied' | 'failed'>('ready');
const copied = computed(() => copyState.value === 'copied');

whenever(
	() => visible.value && tab.value === 'visible',
	() => trial.trackPrompt(props.source, 'viewed'),
	{ once: true },
);

async function copyPrompt() {
	try {
		await navigator.clipboard.writeText(prompt.value);
	} catch {
		copyState.value = 'failed';
		if (promptText.value) window.getSelection()?.selectAllChildren(promptText.value);
		return;
	}
	if (!promptText.value) return;
	copyState.value = 'copied';
	trial.trackPrompt(props.source, 'copied');
}
</script>

<template>
	<N8nCard :class="$style.prompt" data-test-id="mcp-first-prompt">
		<div :class="$style.header">
			<N8nText tag="h3" step="sm" color="text-dark" bold>
				{{ i18n.baseText('experiments.mcpTrial.prompt.title') }}
			</N8nText>
			<N8nButton
				variant="outline"
				size="small"
				data-attr="mcp-first-prompt-copy"
				@click="copyPrompt"
			>
				<template #icon><N8nIcon :icon="copied ? 'check' : 'copy'" size="small" /></template>
				{{
					copied
						? i18n.baseText('generic.copied')
						: i18n.baseText('experiments.mcpTrial.prompt.copy')
				}}
			</N8nButton>
		</div>
		<N8nText tag="p" step="sm" color="text-dark">
			<span ref="promptText" :class="$style.text">{{ prompt }}</span>
		</N8nText>
		<N8nText v-if="copyState === 'failed'" tag="p" role="status" step="xs" color="text-base">
			{{ i18n.baseText('experiments.mcpTrial.prompt.copyFailed') }}
		</N8nText>
		<N8nText v-else tag="p" step="xs" color="text-base">
			{{
				source === 'consent'
					? i18n.baseText('experiments.mcpTrial.prompt.consentHint')
					: i18n.baseText('experiments.mcpTrial.prompt.connectedHint')
			}}
		</N8nText>
	</N8nCard>
</template>

<style module>
.prompt {
	--n8n--card-body--gap: var(--spacing--2xs);
	--card--padding: var(--spacing--xs);

	border-radius: var(--radius--lg);
	background-color: var(--background--subtle);
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
}

.text {
	user-select: all;
}
</style>
