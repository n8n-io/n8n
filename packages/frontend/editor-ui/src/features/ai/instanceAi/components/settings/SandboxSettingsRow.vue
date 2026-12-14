<script setup lang="ts">
import { computed, useId } from 'vue';
import {
	N8nButton,
	N8nSettingsRow,
	N8nSettingsRowConfigure,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { useEnvManagedSwitches } from '../../composables/useEnvManagedSwitches';
import { useInstanceAiConfiguration } from '../../composables/useInstanceAiConfiguration';
import { SANDBOX_PROVIDER_LABELS } from '../../constants';
import { useInstanceAiSettingsStore } from '../../instanceAiSettings.store';

const props = withDefaults(
	defineProps<{
		/** The row sits under a "Code sandbox" section title, so its title names what is set. */
		titled?: boolean;
	}>(),
	{ titled: false },
);
const emit = defineEmits<{ configure: []; enable: [] }>();

const i18n = useI18n();
const store = useInstanceAiSettingsStore();
const { sandboxCredentialId, sandboxConfigured } = useInstanceAiConfiguration();
const { envManagedReason, isSandboxLockedOff: isLockedOff } = useEnvManagedSwitches();
const lockedReasonId = useId();
/** Shown in place of the description while an env var keeps the sandbox off. */
const lockedReason = computed(() =>
	isLockedOff.value ? envManagedReason('sandboxEnabled') : undefined,
);

const isEnvironmentManaged = computed(
	() =>
		!store.isProxyEnabled &&
		!store.isCloudManaged &&
		(store.settings?.sandboxEnvConfigured ?? false),
);
const providerLabel = computed(() =>
	store.settings?.sandboxProvider === 'daytona'
		? SANDBOX_PROVIDER_LABELS.daytona
		: SANDBOX_PROVIDER_LABELS['n8n-sandbox'],
);
const sandboxTitle = computed(() => {
	if (!props.titled) return i18n.baseText('settings.n8nAgent.sandbox.label');
	if (!sandboxConfigured.value) {
		// A saved or environment sandbox that is not on needs no new connection
		const turnedOff = isLockedOff.value || isEnvironmentManaged.value || sandboxCredentialId.value;
		return i18n.baseText(
			turnedOff ? 'settings.n8nAgent.sandbox.off.title' : 'settings.n8nAgent.sandbox.missing.title',
		);
	}
	if (isEnvironmentManaged.value) return i18n.baseText('settings.n8nAgent.sandbox.env.title');
	if (sandboxCredentialId.value) return providerLabel.value;
	return i18n.baseText('settings.n8nAgent.sandbox.label');
});
const sandboxValue = computed(() => {
	if (isEnvironmentManaged.value) return i18n.baseText('instanceAi.onboarding.foundOnServer');
	// A title with the provider leaves only the dialog to offer
	if (sandboxCredentialId.value) {
		return props.titled ? i18n.baseText('generic.configure') : providerLabel.value;
	}
	return i18n.baseText('settings.n8nAgent.sandbox.env.value');
});
const sandboxDescription = computed<{ key: BaseTextKey; warning: boolean }>(() => {
	if (isEnvironmentManaged.value)
		return { key: 'settings.n8nAgent.sandbox.env.description', warning: false };
	if (sandboxCredentialId.value)
		return { key: 'settings.n8nAgent.sandbox.set.description', warning: false };
	return {
		key: props.titled
			? 'settings.n8nAgent.sandbox.missing.hint'
			: 'settings.n8nAgent.sandbox.missing.description',
		warning: true,
	};
});
</script>

<template>
	<N8nSettingsRow
		:title="sandboxTitle"
		:clickable="sandboxConfigured && !isEnvironmentManaged"
		data-test-id="n8n-agent-sandbox-row"
		@click="emit('configure')"
	>
		<template #info>
			<N8nText bold size="medium" color="text-dark" data-test-id="n8n-agent-sandbox-title">
				{{ sandboxTitle }}
			</N8nText>
			<N8nText
				v-if="lockedReason"
				:id="lockedReasonId"
				size="small"
				color="text-light"
				data-test-id="n8n-agent-sandbox-env-reason"
			>
				{{ lockedReason }}
			</N8nText>
			<N8nText v-else size="small" :color="sandboxDescription.warning ? 'warning' : 'text-light'">
				{{ i18n.baseText(sandboxDescription.key) }}
			</N8nText>
		</template>
		<template #action>
			<N8nTooltip
				v-if="isEnvironmentManaged && !sandboxConfigured"
				as-child
				:disabled="!lockedReason"
				:content="lockedReason"
			>
				<N8nButton
					variant="solid"
					size="medium"
					:label="i18n.baseText('settings.n8nAgent.sandbox.enable')"
					:disabled="store.isSaving || isLockedOff"
					:focusable-when-disabled="!!lockedReason"
					:aria-describedby="lockedReason ? lockedReasonId : undefined"
					data-test-id="n8n-agent-sandbox-enable"
					@click="emit('enable')"
				/>
			</N8nTooltip>
			<N8nText
				v-else-if="isEnvironmentManaged"
				size="small"
				color="text-light"
				data-test-id="n8n-agent-sandbox-env-value"
			>
				{{ sandboxValue }}
			</N8nText>
			<N8nTooltip
				v-else-if="!sandboxConfigured"
				as-child
				:disabled="!lockedReason"
				:content="lockedReason"
			>
				<N8nButton
					variant="solid"
					size="medium"
					:label="i18n.baseText('settings.n8nAgent.sandbox.add')"
					:disabled="store.isSaving || isLockedOff"
					:focusable-when-disabled="!!lockedReason"
					:aria-describedby="lockedReason ? lockedReasonId : undefined"
					data-test-id="n8n-agent-sandbox-add"
					@click="emit('configure')"
				/>
			</N8nTooltip>
			<N8nSettingsRowConfigure v-else :value="sandboxValue" />
		</template>
	</N8nSettingsRow>
</template>
