<script lang="ts" setup>
import { N8nIcon } from '@n8n/design-system';
import type { DigestFormat } from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';

defineProps<{ format: DigestFormat }>();
</script>

<template>
	<span :class="$style.tile" aria-hidden="true">
		<template v-if="format === 'priority'">
			<span :class="$style.line"
				><span :class="[$style.dot, $style.dotPrimary]" /><span :class="$style.bar"
			/></span>
			<span :class="$style.line"
				><span :class="[$style.dot, $style.dotSecondary]" /><span :class="$style.bar"
			/></span>
			<span :class="$style.line"
				><span :class="[$style.dot, $style.dotMuted]" /><span :class="[$style.bar, $style.short]"
			/></span>
		</template>

		<template v-else-if="format === 'bullets'">
			<span :class="$style.line"><span :class="$style.dot" /><span :class="$style.bar" /></span>
			<span :class="$style.line"><span :class="$style.dot" /><span :class="$style.bar" /></span>
			<span :class="$style.line"
				><span :class="$style.dot" /><span :class="[$style.bar, $style.short]"
			/></span>
		</template>

		<template v-else-if="format === 'briefing'">
			<span :class="$style.block" />
			<span :class="$style.block" />
			<span :class="$style.block" />
			<span :class="[$style.block, $style.shorter]" />
		</template>

		<N8nIcon v-else icon="sparkles" size="large" color="primary" :class="$style.sparkle" />
	</span>
</template>

<style lang="scss" module>
.tile {
	display: flex;
	flex: none;
	flex-direction: column;
	justify-content: center;
	gap: var(--spacing--5xs);
	width: var(--height--md);
	height: var(--height--md);
	padding: 0 var(--spacing--3xs);
	background: var(--background--subtle);
	border-radius: var(--radius--xs);
}

.line {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.dot {
	flex: none;
	width: var(--spacing--4xs);
	height: var(--spacing--4xs);
	border-radius: var(--radius--full);
	background: var(--icon-color);
}

.dotPrimary {
	background: var(--icon-color--strong);
}

.dotSecondary {
	background: var(--icon-color);
}

.dotMuted {
	background: var(--icon-color--subtle);
}

.bar {
	flex: 1;
	height: var(--spacing--5xs);
	border-radius: var(--radius);
	background: var(--icon-color--subtle);
}

.block {
	height: var(--spacing--5xs);
	border-radius: var(--radius);
	background: var(--icon-color--subtle);
}

.short {
	flex: 0 0 60%;
}

.shorter {
	width: 55%;
}

.sparkle {
	align-self: center;
}
</style>
