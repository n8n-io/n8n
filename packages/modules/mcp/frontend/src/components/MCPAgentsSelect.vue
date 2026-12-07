<script setup lang="ts">
import { useMCPStore } from '../mcp.store';
import { LOADING_INDICATOR_TIMEOUT } from '../mcp.constants';
import { N8nCombobox2, N8nText } from '@n8n/design-system';
import { computed, onMounted, ref, useCssModule } from 'vue';
import type { McpAgent } from '../mcp.types';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { sleep } from '@n8n/utils/sleep';

defineProps<{
	placeholder?: string;
	disabled?: boolean;
}>();

const i18n = useI18n();
const toast = useToast();

const modelValue = defineModel<string[]>({ default: () => [] });

const emit = defineEmits<{
	ready: [];
	confirm: [];
}>();

const mcpStore = useMCPStore();

const isLoading = ref(false);
const hasFetched = ref(false);
const isDropdownVisible = ref(false);
const selectRef = ref<{ focusOnInput: () => void } | null>(null);
const agentOptions = ref<McpAgent[]>([]);
const knownAgents = ref(new Map<string, McpAgent>());
let loadingTimeoutId: ReturnType<typeof setTimeout> | null = null;

const showEmptyState = computed(() => {
	return !isLoading.value && hasFetched.value && agentOptions.value.length === 0;
});

const items = computed(() => {
	const listed = new Set(agentOptions.value.map((agent) => agent.id));
	const retained = modelValue.value.flatMap((id) => {
		if (listed.has(id)) return [];
		const agent = knownAgents.value.get(id);
		return agent ? [agent] : [];
	});
	return [...retained, ...agentOptions.value].flatMap((agent) => {
		if (!agent.id || !agent.name) return [];
		return [{ value: agent.id, label: agent.name }];
	});
});

const $style = useCssModule();

const contentClass = computed(() =>
	[
		isLoading.value ? $style['mcp-agents-select-loading'] : '',
		showEmptyState.value ? $style['mcp-agents-select-empty'] : '',
	]
		.filter(Boolean)
		.join(' '),
);

const projectName = (agent: McpAgent | undefined) => {
	if (!agent) return '';
	return agent.project?.type === 'personal'
		? i18n.baseText('projects.menu.personal')
		: (agent.project?.name ?? '');
};

function rememberAgents(agents: McpAgent[]) {
	const next = new Map(knownAgents.value);
	for (const agent of agents) {
		if (agent.id) next.set(agent.id, agent);
	}
	knownAgents.value = next;
}

async function searchAgents(query?: string) {
	if (loadingTimeoutId) {
		clearTimeout(loadingTimeoutId);
		loadingTimeoutId = null;
	}
	isLoading.value = true;
	hasFetched.value = false;
	try {
		const response = await mcpStore.getMcpEligibleAgents({
			limit: 10,
			query: query ?? undefined,
		});
		agentOptions.value = response?.data ?? [];
		rememberAgents(agentOptions.value);
	} catch (e) {
		toast.showError(e, i18n.baseText('settings.mcp.connectAgents.error'));
	} finally {
		await sleep(LOADING_INDICATOR_TIMEOUT);
		isLoading.value = false;
		hasFetched.value = true;
	}
}

function focusOnInput() {
	selectRef.value?.focusOnInput();
}

function onSearchTerm(value: string) {
	void searchAgents(value.trim() ? value : undefined);
}

function onKeydownCapture(event: KeyboardEvent) {
	if (event.key === 'Enter' && !isDropdownVisible.value && modelValue.value.length > 0) {
		event.preventDefault();
		event.stopPropagation();
		emit('confirm');
	}
}

onMounted(async () => {
	await searchAgents();
	emit('ready');
});

defineExpose({
	focusOnInput,
});
</script>

<template>
	<div @keydown.enter.capture="onKeydownCapture">
		<N8nCombobox2
			ref="selectRef"
			v-model="modelValue"
			v-model:open="isDropdownVisible"
			data-test-id="mcp-agents-select"
			:placeholder="placeholder"
			:disabled="disabled"
			:loading="isLoading"
			multiple
			remote
			:items="items"
			:empty-text="
				showEmptyState ? i18n.baseText('settings.mcp.connectAgents.emptyState') : undefined
			"
			size="medium"
			:content-class="contentClass"
			:teleported="false"
			@update:search-term="onSearchTerm"
		>
			<template #item-label="{ item }">
				<div v-if="knownAgents.get(item.value)" :class="$style.option">
					<N8nText :class="$style.truncate">
						{{ projectName(knownAgents.get(item.value)) }}
					</N8nText>
					<span :class="$style.separator">/</span>
					<N8nText :class="$style.truncate" color="text-dark">
						{{ knownAgents.get(item.value)?.name }}
					</N8nText>
				</div>
			</template>
		</N8nCombobox2>
	</div>
</template>

<style module lang="scss">
.mcp-agents-select-loading,
.mcp-agents-select-empty {
	display: flex;
	min-height: var(--spacing--5xl);
	align-items: center;
	justify-content: space-around;
}

.option {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
	overflow: hidden;
}

.separator {
	user-select: none;
	color: var(--color--text--tint-1);
}

.truncate {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	min-width: 0;
}
</style>
