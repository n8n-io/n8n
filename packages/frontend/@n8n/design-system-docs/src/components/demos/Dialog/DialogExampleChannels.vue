<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIcon,
	N8nIconButton,
	N8nInput,
	N8nInputLabel,
	N8nText,
} from '@n8n/design-system';

type Channel = { type: string; label: string; icon: string; description: string };

const channels: Channel[] = [
	{
		type: 'slack',
		label: 'Slack',
		icon: 'hash',
		description: 'Chat with the agent in a Slack channel.',
	},
	{
		type: 'telegram',
		label: 'Telegram',
		icon: 'send',
		description: 'Chat with the agent through a Telegram bot.',
	},
	{
		type: 'schedule',
		label: 'Schedule',
		icon: 'clock',
		description: 'Run the agent at a fixed time.',
	},
];

const open = ref(false);
const selected = ref<Channel | null>(null);
const credential = ref('');
const submitted = ref(false);
const connected = ref<string[]>([]);

const credentialInput = useTemplateRef<{ focus: () => void }>('credential-input');
const credentialInvalid = computed(() => submitted.value && !credential.value.trim());

const title = computed(() => selected.value?.label ?? 'Add trigger');

/** Returns to the list page each time the dialog opens. */
watch(open, (isOpen) => {
	if (isOpen) goBack();
});

/** Goes back to the list page. */
function goBack() {
	selected.value = null;
	credential.value = '';
	submitted.value = false;
}

/** Saves the channel and closes the dialog. */
function save() {
	if (!selected.value) return;
	submitted.value = true;
	if (credentialInvalid.value) {
		void nextTick(() => credentialInput.value?.focus());
		return;
	}
	connected.value.push(selected.value.type);
	open.value = false;
}
</script>

<template>
	<div>
		<N8nButton label="Add trigger" @click="open = true" />
		<N8nDialog v-model:open="open" size="large">
			<N8nDialogHeader>
				<div :class="$style.title">
					<N8nIconButton
						v-if="selected"
						icon="arrow-left"
						variant="ghost"
						size="small"
						aria-label="Back to channels"
						@click="goBack"
					/>
					<N8nDialogTitle>{{ title }}</N8nDialogTitle>
				</div>
			</N8nDialogHeader>
			<N8nDialogBody>
				<ul v-if="!selected" :class="$style.list">
					<li v-for="channel in channels" :key="channel.type" :class="$style.row">
						<N8nIcon :icon="channel.icon" :size="20" />
						<div :class="$style.text">
							<N8nText bold>{{ channel.label }}</N8nText>
							<N8nText size="small" color="text-light">{{ channel.description }}</N8nText>
						</div>
						<N8nText v-if="connected.includes(channel.type)" size="small" color="success">
							Connected
						</N8nText>
						<N8nButton
							v-else
							variant="outline"
							size="small"
							label="Connect"
							:aria-label="'Connect ' + channel.label"
							@click="selected = channel"
						/>
					</li>
				</ul>
				<form v-else id="channel-setup" novalidate @submit.prevent="save">
					<N8nInputLabel label="Credential" input-name="channel-credential" required>
						<N8nInput
							ref="credential-input"
							id="channel-credential"
							v-model="credential"
							placeholder="Bot token"
							required
							:aria-invalid="credentialInvalid || undefined"
							:aria-describedby="credentialInvalid ? 'channel-credential-error' : undefined"
						/>
						<N8nText
							v-if="credentialInvalid"
							id="channel-credential-error"
							size="small"
							color="danger"
						>
							Enter a bot token.
						</N8nText>
					</N8nInputLabel>
				</form>
			</N8nDialogBody>
			<N8nDialogFooter v-if="selected">
				<N8nButton variant="outline" label="Cancel" @click="open = false" />
				<N8nButton type="submit" form="channel-setup" label="Save" />
			</N8nDialogFooter>
		</N8nDialog>
	</div>
</template>

<style module lang="scss">
.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.list {
	display: flex;
	flex-direction: column;
	margin: 0;
	padding: 0;
	list-style: none;
}

.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	padding-block: var(--spacing--xs);
}

.text {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-width: 0;
}
</style>
