<script setup lang="ts">
import { N8nAvatar } from '@n8n/design-system';

/** CSS variable names. The component reads their values from the document body. */
const colors = ['--color--success', '--color--warning', '--color--secondary'];
</script>

<template>
	<N8nAvatar first-name="Alex" last-name="Morgan" size="large" :colors="colors" />
</template>
