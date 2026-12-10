<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { N8nButton, N8nCallout, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';

import ConnectionDialog from '@/features/ai/instanceAi/components/settings/ConnectionDialog.vue';
import { useEnvManagedSwitches } from '@/features/ai/instanceAi/composables/useEnvManagedSwitches';
import { canManageInstanceAi } from '@/features/ai/instanceAi/instanceAiPermissions';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';

const i18n = useI18n();
const settingsStore = useSettingsStore();
const sandboxStore = useInstanceAiSettingsStore();
const credentialsStore = useCredentialsStore();
const { envManagedReason, isSandboxLockedOff } = useEnvManagedSwitches();

const dialogOpen = ref(false);
const loaded = ref(false);

// The sandbox settings belong to the Assistant module, and only its admins can change them.
const canSetUp = computed(
	() =>
		settingsStore.isModuleActive('instance-ai') === true &&
		!settingsStore.isCloudDeployment &&
		canManageInstanceAi(),
);
/** A connection from environment variables needs only the switch, not the dialog. */
const hasEnvironmentConnection = computed(
	() => sandboxStore.settings?.sandboxEnvConfigured === true,
);
const lockedReason = computed(() =>
	isSandboxLockedOff.value ? envManagedReason('sandboxEnabled') : undefined,
);
const showButton = computed(() => canSetUp.value && loaded.value && !lockedReason.value);

async function setUpSandbox() {
	if (!hasEnvironmentConnection.value) {
		dialogOpen.value = true;
		return;
	}
	sandboxStore.setField('sandboxEnabled', true);
	await sandboxStore.save();
}

onMounted(async () => {
	if (!canSetUp.value) {
		return;
	}
	const [settingsLoaded] = await Promise.all([
		sandboxStore.fetch(),
		credentialsStore.fetchCredentialTypes(false),
	]);
	loaded.value = settingsLoaded && sandboxStore.settings !== null;
});
</script>

<template>
	<N8nCallout theme="warning" :class="$style.callout" data-test-id="collections-sandbox-callout">
		<div :class="$style.copy">
			<N8nText bold>{{ i18n.baseText('settings.context.collections.sandboxOff.title') }}</N8nText>
			<N8nText>
				{{ i18n.baseText('settings.context.collections.sandboxOff.description') }}
				<template v-if="!canSetUp">
					{{ i18n.baseText('settings.context.collections.sandboxOff.askAdmin') }}
				</template>
			</N8nText>
			<N8nText v-if="canSetUp && lockedReason" size="small" color="text-light">
				{{ lockedReason }}
			</N8nText>
		</div>
		<template v-if="showButton" #trailingContent>
			<N8nButton
				variant="outline"
				size="small"
				:loading="sandboxStore.isSaving"
				:label="
					hasEnvironmentConnection
						? i18n.baseText('settings.context.collections.sandboxOff.enable')
						: i18n.baseText('settings.context.collections.sandboxOff.setUp')
				"
				data-test-id="collections-sandbox-set-up"
				@click="setUpSandbox"
			/>
		</template>
	</N8nCallout>
	<ConnectionDialog v-if="dialogOpen" v-model:open="dialogOpen" kind="sandbox" />
</template>

<style lang="scss" module>
.callout {
	width: 100%;
}

.copy {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}
</style>
