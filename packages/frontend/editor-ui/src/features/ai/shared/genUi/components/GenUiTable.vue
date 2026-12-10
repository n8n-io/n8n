<script setup lang="ts">
import { N8nBadge, N8nMarkdown, N8nScrollArea } from '@n8n/design-system';

import { toneToBadgeVariant } from '../badgeVariant';
import type { GenUiTableCell } from '../genUiCatalog';

defineProps<{
	columns: string[];
	rows: GenUiTableCell[][];
}>();

function isBadgeCell(cell: GenUiTableCell): cell is Exclude<GenUiTableCell, string> {
	return typeof cell === 'object' && cell !== null && 'badge' in cell;
}
</script>

<template>
	<N8nScrollArea
		enable-horizontal-scroll
		:enable-vertical-scroll="false"
		edge-fade="x"
		:class="$style.wrapper"
		data-test-id="gen-ui-table"
	>
		<table :class="$style.table">
			<thead>
				<tr>
					<th
						v-for="(column, colIdx) in columns"
						:key="colIdx"
						scope="col"
						:class="$style.headerCell"
					>
						{{ column }}
					</th>
				</tr>
			</thead>
			<tbody>
				<tr v-for="(row, rowIdx) in rows" :key="rowIdx" :class="$style.row">
					<td
						v-for="(cell, cellIdx) in row"
						:key="cellIdx"
						:class="[$style.cell, cellIdx === 0 && $style.keyCell]"
					>
						<N8nBadge
							v-if="isBadgeCell(cell)"
							:variant="toneToBadgeVariant(cell.tone)"
							size="xsmall"
						>
							{{ cell.badge }}
						</N8nBadge>
						<N8nMarkdown v-else :content="cell" class="n8n-markdown" :class="$style.markdown" />
					</td>
				</tr>
			</tbody>
		</table>
	</N8nScrollArea>
</template>

<style lang="scss" module>
.wrapper {
	width: 100%;
}

.table {
	width: 100%;
	border-collapse: collapse;
	font-size: var(--font-size--sm);
	line-height: var(--line-height--md);
}

.headerCell {
	padding-block: var(--spacing--3xs);
	padding-inline: 0 var(--spacing--sm);
	text-align: start;
	font-size: var(--font-size--xs);
	font-weight: var(--font-weight--medium);
	color: var(--text-color--subtler);
	border-bottom: var(--border-width, 1px) var(--border-style, solid) var(--border-color--subtle);
	white-space: nowrap;

	&:last-child {
		padding-inline-end: 0;
	}
}

.row {
	border-bottom: var(--border-width, 1px) var(--border-style, solid) var(--border-color--subtle);

	&:last-child {
		border-bottom: none;
	}
}

.cell {
	padding-block: var(--spacing--2xs);
	padding-inline: 0 var(--spacing--sm);
	vertical-align: top;
	color: var(--text-color);

	&:last-child {
		padding-inline-end: 0;
	}
}

.keyCell {
	font-weight: var(--font-weight--medium);
	white-space: nowrap;
}

.markdown {
	--n8n-markdown--font-size--base: var(--font-size--sm);
	--n8n-markdown--line-height: var(--line-height--md);
	--n8n-markdown--color: currentColor;
	--n8n-markdown--spacing: var(--spacing--4xs);
}
</style>
