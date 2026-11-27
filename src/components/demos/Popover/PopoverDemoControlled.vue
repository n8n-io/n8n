<script setup lang="ts">
import { ref } from 'vue';
import { N8nAvatar, N8nButton, N8nIcon, N8nPopover, N8nText } from '@n8n/design-system';

const open = ref(false);

const user = {
	firstName: 'Michael',
	lastName: 'Drury',
	title: 'Senior AI Software Engineer',
	pronouns: 'he/him',
	localTime: '3:30 PM',
};

/** Runs a profile action, then closes the popover. */
function runAction(close: () => void) {
	close();
}
</script>

<template>
	<N8nPopover v-model:open="open" width="320px" :enable-scrolling="false">
		<template #trigger>
			<N8nButton variant="ghost" class="trigger">
				<N8nAvatar :first-name="user.firstName" :last-name="user.lastName" size="xsmall" />
				{{ user.firstName }} {{ user.lastName }}
			</N8nButton>
		</template>
		<template #content="{ close }">
			<div class="profile">
				<div class="header">
					<N8nAvatar :first-name="user.firstName" :last-name="user.lastName" size="large" />
					<div class="details">
						<div class="name">
							<N8nText bold>{{ user.firstName }} {{ user.lastName }}</N8nText>
							<span class="status" aria-label="Online" />
						</div>
						<N8nText size="small">{{ user.title }}</N8nText>
						<N8nText size="small" color="text-light">{{ user.pronouns }}</N8nText>
					</div>
				</div>
				<div class="footer">
					<div class="time">
						<N8nIcon icon="clock" color="text-light" aria-hidden="true" />
						<N8nText size="small">{{ user.localTime }} local time</N8nText>
					</div>
					<div class="actions">
						<N8nButton
							variant="outline"
							size="small"
							icon="message-circle"
							label="Message"
							@click="runAction(close)"
						/>
						<N8nButton
							variant="outline"
							size="small"
							icon="headphones"
							label="Huddle"
							@click="runAction(close)"
						/>
						<N8nButton
							variant="outline"
							size="small"
							icon="user-plus"
							label="VIP"
							@click="runAction(close)"
						/>
					</div>
				</div>
			</div>
		</template>
	</N8nPopover>
</template>

<style scoped>
.trigger {
	gap: var(--spacing--2xs);
}

.header {
	display: flex;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm);
	border-bottom: var(--border);
}

.details {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

.name {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.status {
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	border-radius: 50%;
	background-color: var(--color--success);
}

.footer {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm);
}

.time {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.actions {
	display: flex;
	gap: var(--spacing--2xs);
}
</style>
