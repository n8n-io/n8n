<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { N8nIcon, N8nIconButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	deletePlannedPrompt,
	getPlannedPrompts,
	type AgentPlannedPrompt,
} from '../composables/useAgentApi';

const props = defineProps<{ projectId: string; agentId: string; threadId: string }>();

const i18n = useI18n();
const rootStore = useRootStore();
const prompts = ref<AgentPlannedPrompt[]>([]);
const now = ref(Date.now());

async function load() {
	try {
		prompts.value = await getPlannedPrompts(
			rootStore.restApiContext,
			props.projectId,
			props.agentId,
			props.threadId,
		);
	} catch {
		prompts.value = [];
	}
}

async function remove(id: string) {
	prompts.value = prompts.value.filter((prompt) => prompt.id !== id);
	await deletePlannedPrompt(
		rootStore.restApiContext,
		props.projectId,
		props.agentId,
		props.threadId,
		id,
	);
}

function dueText(dueAt: string) {
	const minutes = Math.ceil((new Date(dueAt).getTime() - now.value) / 60_000);
	return minutes <= 1
		? i18n.baseText('agents.chat.plannedPrompts.dueSoon')
		: i18n.baseText('agents.chat.plannedPrompts.dueIn', { interpolate: { minutes: `${minutes}` } });
}

// ponytail: polling every 3 seconds. A push event would remove the delay and the requests.
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
	void load();
	timer = setInterval(() => {
		now.value = Date.now();
		void load();
	}, 3000);
});
onBeforeUnmount(() => clearInterval(timer));
watch(() => props.threadId, load);

const visible = computed(() => prompts.value.length > 0);
</script>

<template>
	<div v-if="visible" :class="$style.box" data-test-id="agent-planned-prompts">
		<N8nText size="small" bold color="text-light">
			{{ i18n.baseText('agents.chat.plannedPrompts.title') }}
		</N8nText>
		<div v-for="item in prompts" :key="item.id" :class="$style.row" :title="item.prompt">
			<N8nIcon icon="clock" size="small" />
			<span :class="$style.label">{{ item.label }}</span>
			<N8nText size="xsmall" color="text-light">{{ dueText(item.dueAt) }}</N8nText>
			<N8nIconButton
				icon="trash-2"
				variant="ghost"
				size="small"
				:aria-label="i18n.baseText('agents.chat.plannedPrompts.delete')"
				data-test-id="agent-planned-prompt-delete"
				@click="remove(item.id)"
			/>
		</div>
	</div>
</template>

<style lang="scss" module>
.box {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	width: 16rem;
	padding: var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--lg);
	background: var(--color--background--light-2);
}

.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.label {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	font-size: var(--font-size--sm);
	text-overflow: ellipsis;
	white-space: nowrap;
}
</style>
