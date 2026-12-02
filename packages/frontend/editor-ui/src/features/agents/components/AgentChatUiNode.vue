<script setup lang="ts">
import type { AgentUiNode } from '../utils/agentRichBlock';

defineProps<{
	node: AgentUiNode;
}>();
</script>

<template>
	<div v-if="node.type === 'stack'" :class="$style.stack">
		<AgentChatUiNode v-for="(child, index) in node.children" :key="index" :node="child" />
	</div>
	<div v-else-if="node.type === 'table'" :class="$style.tableWrap">
		<table :class="$style.table">
			<thead>
				<tr>
					<th v-for="(column, index) in node.columns" :key="index">{{ column }}</th>
				</tr>
			</thead>
			<tbody>
				<tr v-for="(row, rowIndex) in node.rows" :key="rowIndex">
					<td v-for="(cell, cellIndex) in row" :key="cellIndex">{{ cell }}</td>
				</tr>
			</tbody>
		</table>
	</div>
	<section v-else :class="$style.card">
		<h3 v-if="node.title" :class="$style.cardTitle">{{ node.title }}</h3>
		<p v-if="node.text" :class="$style.cardText">{{ node.text }}</p>
	</section>
</template>

<style lang="scss" module>
.stack {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.tableWrap {
	overflow-x: auto;
}

.table {
	width: 100%;
	border-collapse: separate;
	border-spacing: 0;
	border: var(--border-width) solid var(--border-color);
	border-radius: var(--radius);
	background: var(--color--background--light-2);
	font-size: var(--font-size--sm);

	th,
	td {
		padding: var(--spacing--2xs) var(--spacing--xs);
		border-bottom: var(--border-width) solid var(--border-color);
		text-align: left;
	}

	tr:last-child td {
		border-bottom: 0;
	}

	th {
		background: var(--background--subtle);
		font-weight: var(--font-weight--medium);
	}
}

.card {
	padding: var(--spacing--sm);
	border: var(--border-width) solid var(--border-color);
	border-radius: var(--radius);
	background: var(--color--background--light-2);
}

.cardTitle {
	margin: 0;
	font-size: var(--font-size--md);
	font-weight: var(--font-weight--medium);
}

.cardText {
	margin: var(--spacing--2xs) 0 0;
}
</style>
