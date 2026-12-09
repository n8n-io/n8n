<script setup lang="ts">
import { useId } from 'vue';
import { N8nSettingsRow, N8nSwitch, N8nText, N8nTooltip } from '@n8n/design-system';

/**
 * A settings row with a switch that something outside the page can lock, such as an env var.
 * A locked switch shows its reason under the description, in a tooltip, and to screen readers.
 */
const props = withDefaults(
	defineProps<{
		title: string;
		description: string;
		enabled: boolean;
		disabled?: boolean;
		maxDescriptionLines?: number;
		/** Why the switch is locked. The switch is editable when unset. */
		lockReason?: string;
		switchTestId?: string;
		reasonTestId?: string;
	}>(),
	{
		disabled: false,
		maxDescriptionLines: undefined,
		lockReason: undefined,
		switchTestId: undefined,
		reasonTestId: undefined,
	},
);

const emit = defineEmits<{ 'update:enabled': [value: boolean] }>();

const reasonId = useId();
</script>

<template>
	<N8nSettingsRow
		:title="props.title"
		:description="props.description"
		:max-description-lines="props.maxDescriptionLines"
	>
		<template v-if="lockReason" #info>
			<N8nText bold size="medium" color="text-dark">{{ title }}</N8nText>
			<N8nText size="small" color="text-light">{{ description }}</N8nText>
			<N8nText :id="reasonId" size="small" color="text-light" :data-test-id="reasonTestId">
				{{ lockReason }}
			</N8nText>
		</template>
		<template #action>
			<N8nTooltip :disabled="!lockReason" :content="lockReason">
				<N8nSwitch
					:model-value="enabled"
					:disabled="disabled || !!lockReason"
					:aria-label="title"
					:aria-describedby="lockReason ? reasonId : undefined"
					:data-test-id="switchTestId"
					@update:model-value="emit('update:enabled', $event)"
				/>
			</N8nTooltip>
		</template>
	</N8nSettingsRow>
</template>
