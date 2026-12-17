<script setup lang="ts">
import type { InstanceAiConnectionKind } from '../../constants';
import InstanceAiOnboardingWizard from '../../onboarding/InstanceAiOnboardingWizard.vue';
import type { InstanceAiOnboardingStep } from '../../onboarding/useInstanceAiOnboarding';

const open = defineModel<boolean>('open', { required: true });

const props = withDefaults(
	defineProps<{
		kind: InstanceAiConnectionKind;
		setup?: boolean;
		/** What the model dialog does. Without it, the dialog picks the mode from the saved state. */
		modelMode?: 'new' | 'edit' | 'model';
		/** The connection that the model dialog edits or sets as active. */
		modelConnectionId?: string;
	}>(),
	{ setup: false, modelMode: undefined, modelConnectionId: undefined },
);

const emit = defineEmits<{ saved: [] }>();

const setupSequence: InstanceAiOnboardingStep[] = ['model', 'sandbox', 'search', 'done'];

function handleAdvance(): void {
	emit('saved');
	if (!props.setup) open.value = false;
}
</script>

<template>
	<InstanceAiOnboardingWizard
		:open="open"
		:step="kind"
		:edit-mode="true"
		:allow-unchanged="setup"
		:sequence="setupSequence"
		model-value=""
		sandbox-value=""
		search-value=""
		:compose-fast-path="false"
		surface="settings"
		:model-mode="modelMode"
		:model-connection-id="modelConnectionId"
		@update:open="open = $event"
		@advance="handleAdvance"
	/>
</template>
