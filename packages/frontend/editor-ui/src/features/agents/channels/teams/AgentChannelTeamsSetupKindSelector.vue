<script setup lang="ts">
import { N8nSelect2 } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import type { AgentChannelRuntime } from '../types';
import AgentChannelTeamsOptionLabel from './AgentChannelTeamsOptionLabel.vue';
import { isTeamsChannelRuntime, type TeamsSetupKind } from './useTeamsChannelRuntime';

const props = defineProps<{
	runtime: AgentChannelRuntime;
	disabled?: boolean;
}>();

const i18n = useI18n();

const visible = computed(
	() =>
		isTeamsChannelRuntime(props.runtime) && props.runtime.managedSetup.value.managedSetupAvailable,
);

const setupKind = computed<TeamsSetupKind>(() =>
	isTeamsChannelRuntime(props.runtime) ? props.runtime.setupKind.value : 'managed',
);

function optionDescription(value: string | number) {
	return options.value.find((option) => option.value === value)?.description;
}

function onSetupKindChange(value: string | number | undefined) {
	if (!isTeamsChannelRuntime(props.runtime)) return;
	if (value === 'managed' || value === 'manual') props.runtime.setupKind.value = value;
}

const options = computed(() => [
	{
		value: 'managed',
		label: i18n.baseText('agents.channels.teams.setupKind.recommended'),
		description: i18n.baseText('agents.channels.teams.setupKind.recommendedDescription'),
	},
	{
		value: 'manual',
		label: i18n.baseText('agents.channels.teams.setupKind.manual'),
		description: i18n.baseText('agents.channels.teams.setupKind.manualDescription'),
	},
]);
</script>

<template>
	<div v-if="visible" :class="$style.teamsSetupKindSelector">
		<N8nSelect2
			:model-value="setupKind"
			:items="options"
			:disabled="disabled"
			size="medium"
			data-testid="teams-setup-kind-selector"
			@update:model-value="onSetupKindChange"
		>
			<template #item-label="{ item }">
				<AgentChannelTeamsOptionLabel
					:label="item.label"
					:description="optionDescription(item.value)"
				/>
			</template>
		</N8nSelect2>
	</div>
</template>

<style module lang="scss">
.teamsSetupKindSelector {
	--input--radius: var(--radius--xs);

	flex-shrink: 0;
	width: 240px;
}
</style>
