<script setup lang="ts">
import { N8nCard, N8nHeading, N8nText } from '@n8n/design-system';
</script>

<template>
	<N8nCard :class="$style.card">
		<template #header>
			<N8nHeading tag="h2" size="small" bold>
				Name: worker-7f3a (n8n-worker-1) | Pool: default | Queue: jobs
			</N8nHeading>
		</template>
		<N8nText size="small" color="text-light">
			Last updated 4s ago | n8n-Version: 1.92.0 | Architecture: x64 (linux) | Uptime: 2d 4h
		</N8nText>
		<template #footer>
			<N8nText size="small" color="text-light"
				>Average load: 0.42 | Free memory: 3.1GB / 8GB</N8nText
			>
		</template>
	</N8nCard>
</template>

<style module lang="scss">
.card {
	width: 100%;
}
</style>
