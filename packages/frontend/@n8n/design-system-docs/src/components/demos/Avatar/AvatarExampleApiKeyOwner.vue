<script setup lang="ts">
import { N8nAvatar, N8nText } from '@n8n/design-system';

const owners = [
	{
		id: '1',
		firstName: 'Alex',
		lastName: 'Morgan',
		email: 'alex.morgan@acme.com',
		isCurrentUser: true,
	},
	{
		id: '2',
		firstName: 'Priya',
		lastName: 'Shah',
		email: 'priya.shah@acme.com',
		isCurrentUser: false,
	},
	{
		id: '3',
		firstName: 'Jonas',
		lastName: 'Becker',
		email: 'jonas.becker@acme.com',
		isCurrentUser: false,
	},
];
</script>

<template>
	<div :class="$style.list">
		<div v-for="owner in owners" :key="owner.id" :class="$style.cell">
			<N8nAvatar :first-name="owner.firstName" :last-name="owner.lastName" size="xsmall" />
			<div :class="$style.info">
				<N8nText size="small" color="text-dark">
					{{ owner.firstName }} {{ owner.lastName }}
					<N8nText v-if="owner.isCurrentUser" size="small" color="text-base">(you)</N8nText>
				</N8nText>
				<N8nText size="xsmall" color="text-light">{{ owner.email }}</N8nText>
			</div>
		</div>
	</div>
</template>

<style module lang="scss">
.list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.cell {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.info {
	display: flex;
	flex-direction: column;
}
</style>
