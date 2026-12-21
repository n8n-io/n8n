<script setup lang="ts">
import { N8nIconButton } from '@n8n/design-system';
import { onMounted, onUnmounted, ref, watch } from 'vue';

const props = defineProps<{ controls: string }>();

const open = ref(false);

function closeOnEscape(event: KeyboardEvent) {
	if (event.key === 'Escape') open.value = false;
}

function closeOnDesktop(event: MediaQueryListEvent) {
	if (event.matches) open.value = false;
}

let desktop: MediaQueryList | undefined;

watch(open, (isOpen) => {
	document.body.toggleAttribute('data-nav-open', isOpen);
	if (isOpen) document.getElementById(props.controls)?.querySelector<HTMLElement>('li a')?.focus();
});

onMounted(() => {
	desktop = window.matchMedia('(width >= 48rem)');
	desktop.addEventListener('change', closeOnDesktop);
	document.addEventListener('keydown', closeOnEscape);
});

onUnmounted(() => {
	desktop?.removeEventListener('change', closeOnDesktop);
	document.removeEventListener('keydown', closeOnEscape);
	document.body.removeAttribute('data-nav-open');
});
</script>

<template>
	<N8nIconButton
		:icon="open ? 'x' : 'menu'"
		variant="ghost"
		:aria-label="open ? 'Close navigation' : 'Open navigation'"
		:aria-expanded="open"
		:aria-controls="controls"
		@click="open = !open"
	/>
</template>
