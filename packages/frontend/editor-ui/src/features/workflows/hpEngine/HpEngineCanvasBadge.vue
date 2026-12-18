<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue';
import { watchDebounced } from '@vueuse/core';
import { N8nIcon, N8nTooltip } from '@n8n/design-system';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useHpEngineStore } from './hpEngine.store';

/**
 * Shows next to the Run button whether the canvas workflow runs on the HP Engine, or
 * which nodes keep it on n8n. Re-checks the unsaved canvas state after each edit.
 */
const workflowDocumentStore = injectWorkflowDocumentStore();
const hpEngineStore = useHpEngineStore();

const canvasState = computed(() => ({
	id: workflowDocumentStore.value.workflowId,
	nodes: workflowDocumentStore.value.allNodes,
	connections: workflowDocumentStore.value.connectionsBySourceNode,
}));

watchDebounced(
	canvasState,
	() => {
		const { name, nodes, connections, settings } = workflowDocumentStore.value.serialize();
		void hpEngineStore.check({
			id: workflowDocumentStore.value.workflowId,
			name,
			nodes,
			connections,
			settings,
		});
	},
	{ debounce: 800, deep: true, immediate: true },
);

onBeforeUnmount(() => hpEngineStore.reset());

const explanation = computed(() => hpEngineStore.explanation);
const blocking = computed(() => [...hpEngineStore.blockingNodes.values()]);

const label = computed(() => {
	const current = explanation.value;
	if (!current) return '';
	if (current.route) return 'HP engine';
	if (current.reason === 'engine_v2') return 'Runs on n8n (engine v2)';
	const count = blocking.value.length;
	if (count === 0) return 'Runs on n8n';
	return `Runs on n8n · ${count} ${count === 1 ? "node can't" : "nodes can't"} compile`;
});

function describe(details: string | null, reason: string | null): string {
	return details ?? reason ?? 'not supported by the HP engine';
}
</script>

<template>
	<N8nTooltip v-if="explanation?.enabled" placement="top" :show-after="200">
		<template #content>
			<div v-if="explanation.route">Manual, webhook and trigger runs go to the HP engine.</div>
			<div v-else-if="explanation.reason === 'engine_v2'">
				This workflow is set to engine v2, so it does not use the HP engine.
			</div>
			<div v-else>
				<div :class="$style.title">These nodes keep this workflow on n8n:</div>
				<ul :class="$style.list">
					<li v-for="node in blocking" :key="node.name">
						<strong>{{ node.name }}</strong
						>: {{ describe(node.details, node.reason) }}
					</li>
				</ul>
				<div v-if="blocking.length === 0">{{ explanation.reason }}</div>
			</div>
		</template>
		<div
			:class="[$style.badge, explanation.route ? $style.native : $style.fallback]"
			data-test-id="hp-engine-canvas-badge"
		>
			<N8nIcon icon="zap" size="small" />
			<span>{{ label }}</span>
		</div>
	</N8nTooltip>
</template>

<style lang="scss" module>
.badge {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	padding: var(--spacing--4xs) var(--spacing--2xs);
	border-radius: var(--radius--lg);
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--medium);
	white-space: nowrap;
	background-color: var(--color--background--light-3);
	border: var(--border);
	cursor: default;
}

.native {
	color: var(--color--success);
}

.fallback {
	color: var(--color--warning);
}

.title {
	margin-bottom: var(--spacing--4xs);
}

.list {
	margin: 0;
	padding-left: var(--spacing--sm);
	max-width: 420px;
}
</style>
