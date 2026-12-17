<script lang="ts" setup>
import { N8nLogo } from '@n8n/design-system';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { MAILBOX_NODE_TYPE } from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';

withDefaults(
	defineProps<{
		/** Large for the intro, small next to the heading of the chat. */
		size?: 'large' | 'small';
	}>(),
	{ size: 'large' },
);

const nodeTypesStore = useNodeTypesStore();
</script>

<template>
	<!-- The mailboxes the workflow can read, with n8n between them. Only decoration. -->
	<div :class="[$style.logos, $style[size]]" aria-hidden="true">
		<span :class="[$style.tile, $style.left]">
			<NodeIcon
				:node-type="nodeTypesStore.getNodeType(MAILBOX_NODE_TYPE.gmail)"
				:size="size === 'large' ? 24 : 14"
			/>
		</span>
		<span :class="[$style.tile, $style.center]">
			<N8nLogo size="small" :collapsed="true" release-channel="stable" :class="$style.n8n" />
		</span>
		<span :class="[$style.tile, $style.right]">
			<NodeIcon
				:node-type="nodeTypesStore.getNodeType(MAILBOX_NODE_TYPE.outlook)"
				:size="size === 'large' ? 24 : 14"
			/>
		</span>
	</div>
</template>

<style lang="scss" module>
// Three tiles that overlap a little and fan out, like cards on a table.
.logos {
	--logos--tile: var(--height--2xl);
	--logos--radius: var(--radius--sm);
	--logos--overlap: var(--spacing--2xs);
	--logos--mark: var(--spacing--lg);
	--logos--lift: var(--spacing--4xs);

	display: flex;
	flex: none;
	align-items: center;
	padding-inline-start: var(--spacing--4xs);
}

.small {
	--logos--tile: var(--height--sm);
	--logos--radius: var(--radius--xs);
	--logos--overlap: var(--spacing--4xs);
	--logos--mark: var(--spacing--sm);

	.center {
		transform: none;
	}
}

.tile {
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--logos--tile);
	height: var(--logos--tile);
	background: var(--background--surface);
	background-clip: padding-box;
	border: var(--border);
	border-radius: var(--logos--radius);
	box-shadow: var(--shadow--xs);

	& + & {
		margin-inline-start: calc(-1 * var(--logos--overlap));
	}
}

.left {
	transform: rotate(-10deg);
}

.center {
	position: relative;
	z-index: 1;
	transform: translateY(calc(-1 * var(--logos--lift)));
}

.right {
	transform: rotate(10deg);
}

// The logo comes with the spacing of the sidebar. In the tile it only needs its mark.
.n8n {
	padding: 0;
	margin: 0;

	svg {
		width: var(--logos--mark);
		height: auto;
	}
}

@media (prefers-reduced-motion: no-preference) {
	.large {
		.left,
		.right {
			animation: fan-out var(--duration--base) var(--easing--ease-out) both;
		}

		.left {
			--fan-from: translateX(var(--spacing--sm)) rotate(0deg);
		}

		.right {
			--fan-from: translateX(calc(-1 * var(--spacing--sm))) rotate(0deg);
		}
	}
}

@keyframes fan-out {
	from {
		opacity: 0;
		transform: var(--fan-from);
	}
}
</style>
