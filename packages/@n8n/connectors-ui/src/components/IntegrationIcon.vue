<script setup lang="ts">
import { N8nIcon } from '@n8n/design-system';
import { ref, watch } from 'vue';

const props = withDefaults(
	defineProps<{ iconUrl: string | null; title: string; size?: 'small' | 'large' }>(),
	{ size: 'small' },
);

const failed = ref(false);
watch(
	() => props.iconUrl,
	() => (failed.value = false),
);
</script>

<template>
	<span :class="[$style.icon, $style[size]]">
		<img v-if="iconUrl && !failed" :src="iconUrl" :alt="title" @error="failed = true" />
		<N8nIcon v-else icon="plug" :size="size === 'large' ? 'xlarge' : 'medium'" />
	</span>
</template>

<style module>
.icon {
	display: inline-flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	border-radius: var(--radius);
	background-color: var(--background--subtle);
	color: var(--text-color--subtle);
}

.icon img {
	width: 70%;
	height: 70%;
	object-fit: contain;
}

.small {
	width: var(--spacing--xl);
	height: var(--spacing--xl);
}

.large {
	width: var(--spacing--3xl);
	height: var(--spacing--3xl);
}
</style>
