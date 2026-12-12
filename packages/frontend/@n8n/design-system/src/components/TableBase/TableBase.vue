<script setup lang="ts">
import { computed, useSlots, type VNode } from 'vue';

import type { TableBaseVariant } from './TableBase.types';

/** Must match the row styles below: td height + 1px border-bottom, by variant. */
const ROW_HEIGHT_PX = { framed: 49, flat: 54 } as const;
/** Must match the header styles below: th height + 1px border-bottom, by variant. */
const HEADER_HEIGHT_PX = { framed: 37, flat: 29 } as const;

interface TableBaseProps {
	/**
	 * Maximum number of body rows visible before the table scrolls vertically.
	 * Unset (default): the table grows with its content, exactly as before.
	 * Counts body rows only — a sticky `thead`, if present, adds its own
	 * height on top so it doesn't eat into the body rows' visible space.
	 */
	maxDisplayedRows?: number;
	/**
	 * `framed` (default): a bordered box with a shaded header.
	 * `flat`: no frame, a quiet header and hairline dividers, like the resource lists.
	 * Set `--n8n-table--inset` to move the first and last cell content in from the edges.
	 */
	variant?: TableBaseVariant;
}

const props = withDefaults(defineProps<TableBaseProps>(), { variant: 'framed' });
const slots = useSlots();

const hasHeader = computed(() =>
	(slots.default?.({}) ?? []).some((vnode: VNode) => vnode.type === 'thead'),
);

const scrollStyle = computed(() => {
	if (!props.maxDisplayedRows) return undefined;
	const headerHeight = hasHeader.value ? HEADER_HEIGHT_PX[props.variant] : 0;
	return {
		maxHeight: `${props.maxDisplayedRows * ROW_HEIGHT_PX[props.variant] + headerHeight}px`,
	};
});
</script>

<template>
	<div :class="[$style.n8nTable, { [$style.flat]: variant === 'flat' }]">
		<div :class="$style.n8nTableScroll" :style="scrollStyle" data-test-id="table-base-scroll">
			<table>
				<slot />
			</table>
		</div>
	</div>
</template>

<style lang="scss" module>
.n8nTableScroll {
	max-height: 100%;
	overflow: auto;
	position: relative;
}
.n8nTable {
	height: 100%;
	border-radius: 8px;
	border: 1px solid var(--color--foreground);
	overflow: hidden;
	font-size: var(--font-size--sm);

	table {
		width: 100%;
		border-collapse: separate;
		border-spacing: 0;
		white-space: nowrap;

		> thead {
			position: sticky;
			top: 0;
			z-index: 2;
		}
	}

	th,
	td {
		text-align: left;
	}

	th {
		background-color: var(--color--background--light-1);
		color: var(--color--text);
		font-weight: var(--font-weight--medium);
		font-size: 12px;
		padding: 0 8px;
		text-transform: capitalize;
		height: 36px;
		white-space: nowrap;
		border-bottom: 1px solid var(--color--foreground);

		&:first-child {
			padding-left: 16px;
		}
		&:last-child {
			padding-right: 16px;
		}
	}

	tbody > tr {
		&:hover {
			background-color: var(--color--background--light-2);
		}

		&:last-child > td {
			border-bottom: 0;
		}
	}

	tr {
		background-color: var(--color--background--light-3);
	}

	td {
		color: var(--color--text--shade-1);
		padding: 0 8px;
		height: 48px;

		border-bottom: 1px solid var(--color--foreground);

		&:first-child {
			padding-left: 16px;
		}
		&:last-child {
			padding-right: 16px;
		}
	}
}

// Flat rows, like the resource lists: no frame, a quiet header, hairline dividers, a fill on hover.
.n8nTable.flat {
	--n8n-table--divider: var(--border-width, 1px) solid var(--border-color--subtle);

	border: none;
	border-radius: 0;

	th,
	td {
		padding-inline: var(--spacing--2xs);

		&:first-child {
			padding-inline-start: var(--n8n-table--inset, var(--spacing--sm));
		}
		&:last-child {
			padding-inline-end: var(--n8n-table--inset, var(--spacing--sm));
		}
	}

	th {
		// With the divider, the height of the resource list header (29px)
		height: var(--height--sm);
		background-color: transparent;
		color: var(--text-color--subtler);
		font-size: var(--font-size--2xs);
		font-weight: var(--font-weight--regular);
		text-transform: none;
		border-bottom: var(--n8n-table--divider);
	}

	tr {
		background-color: transparent;
	}

	td {
		// With the divider, the height of a resource list row (54px)
		height: calc(var(--height--3xl) - var(--spacing--5xs) - var(--border-width, 1px));
		color: var(--text-color);
		border-bottom: var(--n8n-table--divider);
	}

	tbody > tr {
		&:last-child > td {
			border-bottom: var(--n8n-table--divider);
		}

		// A hovered row has a rounded fill. Hide the dividers that touch it.
		&:hover {
			background-color: transparent;

			> td {
				background-color: var(--background--hover);
				border-bottom-color: transparent;
			}
		}

		&:has(+ tr:hover) > td {
			border-bottom-color: transparent;
		}

		> td:first-child {
			border-start-start-radius: var(--radius);
			border-end-start-radius: var(--radius);
		}

		> td:last-child {
			border-start-end-radius: var(--radius);
			border-end-end-radius: var(--radius);
		}
	}
}
</style>
