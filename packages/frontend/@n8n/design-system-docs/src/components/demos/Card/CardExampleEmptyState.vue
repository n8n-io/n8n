<script setup lang="ts">
import { N8nCard, N8nHeading, N8nIcon, N8nText } from '@n8n/design-system';
import type { IconName } from '@n8n/design-system';

const tiles: Array<{ id: string; label: string; icon: IconName }> = [
	{ id: 'demo', label: 'Run live demo', icon: 'zap' },
	{ id: 'agent', label: 'Build an agent', icon: 'robot' },
	{ id: 'workflow', label: 'Start from scratch', icon: 'workflow' },
];

/** Start the action for the selected tile. */
function selectTile(id: string) {
	return id;
}
</script>

<template>
	<div :class="$style.layout">
		<N8nHeading tag="h2" size="xlarge" align="center">Welcome, Nathan</N8nHeading>
		<N8nText color="text-base" align="center">Create your first workflow</N8nText>
		<div :class="$style.tiles">
			<N8nCard
				v-for="tile in tiles"
				:key="tile.id"
				:class="$style.tile"
				hoverable
				role="button"
				tabindex="0"
				@click="selectTile(tile.id)"
				@keydown.enter.prevent="selectTile(tile.id)"
				@keydown.space.prevent="selectTile(tile.id)"
			>
				<div :class="$style.content">
					<N8nIcon :icon="tile.icon" size="xlarge" color="foreground-dark" />
					<N8nText size="large">{{ tile.label }}</N8nText>
				</div>
			</N8nCard>
		</div>
	</div>
</template>

<style module lang="scss">
.layout {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
}

.tiles {
	display: flex;
	gap: var(--spacing--sm);
	margin-top: var(--spacing--lg);
}

.tile {
	--card--padding: var(--spacing--lg) var(--spacing--sm);
	width: 160px;
}

.content {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--xs);
	width: 100%;
	text-align: center;
}
</style>
