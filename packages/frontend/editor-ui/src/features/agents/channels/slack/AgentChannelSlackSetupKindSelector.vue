<script setup lang="ts">
import { N8nSelect2 } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import type { AgentChannelRuntime } from '../types';
import { isSlackChannelRuntime, type SlackSetupKind } from './useSlackChannelRuntime';

const props = defineProps<{
	runtime: AgentChannelRuntime;
	disabled?: boolean;
}>();

const i18n = useI18n();

const visible = computed(
	() => isSlackChannelRuntime(props.runtime) && props.runtime.setup.value.managedSetupAvailable,
);

const setupKind = computed<SlackSetupKind>(() =>
	isSlackChannelRuntime(props.runtime) ? props.runtime.setupKind.value : 'managed',
);

const setupKindItems = computed(() => [
	{
		value: 'managed',
		label: i18n.baseText('agents.channels.slack.setupKind.recommended'),
	},
	{
		value: 'manual',
		label: i18n.baseText('agents.channels.slack.setupKind.manual'),
	},
]);

function onSetupKindChange(value: string | number | undefined) {
	if (!isSlackChannelRuntime(props.runtime)) return;
	if (value === 'managed' || value === 'manual') props.runtime.setupKind.value = value;
}
</script>

<template>
	<N8nSelect2
		v-if="visible"
		:model-value="setupKind"
		:items="setupKindItems"
		:class="$style.slackSetupKindSelector"
		:disabled="disabled"
		size="medium"
		data-testid="slack-setup-kind-selector"
		@update:model-value="onSetupKindChange"
	/>
</template>

<style module lang="scss">
.slackSetupKindSelector {
	--input--radius: var(--radius--xs);

	width: 240px;
}
</style>
