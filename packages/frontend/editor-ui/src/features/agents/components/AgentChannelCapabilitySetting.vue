<script setup lang="ts">
/**
 * Opt-in restriction for a channel's capabilities.
 *
 * A channel credential lets the agent reach the platform, but each capability
 * (a context query such as `search_users`, or an action such as `send_dm`) is a
 * separate reach. By default every capability is allowed. Turning the toggle on
 * narrows the agent to the capabilities the builder checks; a published run
 * refuses the rest.
 */
import { computed, ref, watch } from 'vue';
import { N8nCheckbox, N8nSwitch, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import AgentFormSettingRow from './AgentFormSettingRow.vue';

const props = defineProps<{
	/** The allowed subset. Undefined means every capability is allowed. */
	modelValue?: string[];
	/** Every capability a builder can allow or withhold for this channel. */
	capabilities: string[];
}>();

const emit = defineEmits<{
	'update:modelValue': [value: string[] | undefined];
	'update:valid': [valid: boolean];
}>();

const i18n = useI18n();

const toggleId = 'agent-channel-capabilities-toggle';

const restricted = ref(props.modelValue !== undefined);

/** The names allowed right now: the saved subset, or every capability by default. */
const allowed = computed(() => new Set(props.modelValue ?? props.capabilities));

// A restriction with nothing checked would leave the agent unable to act on the
// channel, so Save stays disabled until at least one capability is allowed.
const isValid = computed(() => !restricted.value || allowed.value.size > 0);
watch(isValid, (valid) => emit('update:valid', valid), { immediate: true });

watch(
	() => props.modelValue,
	(value) => {
		restricted.value = value !== undefined;
	},
);

/** A readable label for a raw capability name, e.g. `search_users` to "Search users". */
function humanize(name: string): string {
	const spaced = name.replace(/_/g, ' ');
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function handleToggle(value: boolean) {
	restricted.value = value;
	// On keeps every capability as the starting point; off allows them all.
	emit('update:modelValue', value ? [...props.capabilities] : undefined);
}

function handleCheck(name: string, checked: boolean) {
	const next = new Set(allowed.value);
	if (checked) next.add(name);
	else next.delete(name);
	emit(
		'update:modelValue',
		props.capabilities.filter((capability) => next.has(capability)),
	);
}
</script>

<template>
	<div :class="$style.container">
		<AgentFormSettingRow
			:control-id="toggleId"
			:title="i18n.baseText('agents.channels.capabilities.label')"
			:description="i18n.baseText('agents.channels.capabilities.hint')"
		>
			<N8nSwitch
				:id="toggleId"
				:model-value="restricted"
				:aria-label="i18n.baseText('agents.channels.capabilities.label')"
				data-test-id="agent-channel-capabilities-toggle"
				@update:model-value="handleToggle"
			/>
		</AgentFormSettingRow>

		<div v-if="restricted" :class="$style.list">
			<N8nCheckbox
				v-for="capability in capabilities"
				:key="capability"
				:model-value="allowed.has(capability)"
				:data-test-id="`agent-channel-capability-${capability}`"
				@update:model-value="handleCheck(capability, $event)"
			>
				<template #label>
					<N8nText size="medium">{{ humanize(capability) }}</N8nText>
				</template>
			</N8nCheckbox>
		</div>
	</div>
</template>

<style lang="scss" module>
.container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}
</style>
