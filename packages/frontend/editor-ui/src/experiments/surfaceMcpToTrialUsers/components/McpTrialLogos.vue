<script setup lang="ts">
import { N8nIcon } from '@n8n/design-system';
import { getClientBrand } from '@n8n/frontend-module-mcp';

defineProps<{ surface: 'canvas' | 'sidebar' }>();

const chatGpt = getClientBrand('ChatGPT').icon;
const claude = getClientBrand('Claude').icon;
</script>

<template>
	<span :class="[$style.logos, $style[surface]]" aria-hidden="true">
		<span :class="[$style.plate, $style.chatGpt]">
			<component :is="chatGpt" v-if="chatGpt" :class="$style.glyph" />
		</span>
		<span :class="[$style.plate, $style.mcp]">
			<N8nIcon icon="mcp" :size="surface === 'canvas' ? 21 : 20" />
		</span>
		<span :class="[$style.plate, $style.claude]">
			<component :is="claude" v-if="claude" :class="$style.glyph" />
		</span>
	</span>
</template>

<style lang="scss" module>
.logos {
	display: grid;
	place-items: center;
	isolation: isolate;
	pointer-events: none;
}

.plate {
	grid-area: 1 / 1;
	display: grid;
	place-items: center;
	width: var(--height--xl);
	aspect-ratio: 1;
	border: var(--border-width) solid var(--color--black-alpha-50);
	border-radius: var(--radius--xs);
	color: var(--color--neutral-black);
	background: var(--color--neutral-white);
	background-clip: padding-box;
	box-shadow: var(--shadow--xs);
}

.glyph {
	width: var(--height--2xs);
	height: var(--height--2xs);
}

.chatGpt {
	transform: translate(-80%, 10%) rotate(-8deg);

	.glyph {
		transform: rotate(8deg);
	}
}

.claude {
	transform: translate(80%, 10%) rotate(8deg);

	.glyph {
		transform: rotate(-8deg);
	}
}

.mcp {
	z-index: 1;
}

.sidebar {
	transform: translateY(-7.5%);
}

.canvas {
	.plate {
		width: var(--height--lg);
		border-color: var(--color--black-alpha-100);
	}

	.glyph {
		width: 62%;
		height: 62%;
	}

	.chatGpt {
		transform: translate(-53%, 36%) rotate(-8deg);
	}

	.claude {
		transform: translate(53%, 36%) rotate(8deg);
	}

	.mcp {
		transform: translateY(-47%);
	}
}
</style>
