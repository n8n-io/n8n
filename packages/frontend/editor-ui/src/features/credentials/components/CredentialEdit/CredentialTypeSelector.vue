<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import {
	N8nIcon,
	N8nLink,
	N8nCombobox2,
	N8nPreviewBadge,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { computed, ref } from 'vue';
import { END_USER_CREDENTIALS_DOCS_URL } from '@/app/constants';

const props = withDefaults(
	defineProps<{
		// `true` = end-user (private) credential, `false` = fixed (static) credential.
		// Mirrors the `isResolvable` flag the rest of the modal uses.
		modelValue: boolean;
		// Explainer shown in the help tooltip next to the "Credential type" label.
		infoTip?: string;
		// When set the select is read-only and hovering shows `disabledTooltip`
		// (used when the current role can't change an end-user credential's type).
		disabled?: boolean;
	}>(),
	{
		infoTip: undefined,
		disabled: false,
	},
);

// Controlled component: the parent owns the value and may veto a change (confirm
// dialog), so we only emit the intent and let the prop drive the rendered state.
const emit = defineEmits<{
	'update:modelValue': [value: boolean];
}>();

const i18n = useI18n();

type CredentialTypeValue = 'fixed' | 'endUser';

const selected = computed<CredentialTypeValue>(() => (props.modelValue ? 'endUser' : 'fixed'));

const options = computed(() => [
	{
		value: 'fixed' as const,
		icon: 'key-round' as const,
		title: i18n.baseText('credentialEdit.credentialConfig.credentialType.fixed.title'),
		subtitle: i18n.baseText('credentialEdit.credentialConfig.credentialType.fixed.subtitle'),
	},
	{
		value: 'endUser' as const,
		icon: 'user-round' as const,
		title: i18n.baseText('credentialEdit.credentialConfig.credentialType.endUser.title'),
		subtitle: i18n.baseText('credentialEdit.credentialConfig.credentialType.endUser.subtitle'),
	},
]);

const typeItems = computed(() =>
	options.value.map((option) => ({
		value: option.value,
		label: option.title,
		icon: option.icon,
	})),
);

function optionByValue(value: string) {
	return options.value.find((option) => option.value === value);
}

type ComboboxHandle = { focusOnInput?: () => void };
const selectRef = ref<ComboboxHandle>();

function focusSelect(event: MouseEvent) {
	const target = event.target;
	if (!(target instanceof Element) || target.closest('[role="option"]')) return;
	selectRef.value?.focusOnInput?.();
}

function onTypeChange(value: string | string[] | undefined): void {
	if (value !== 'fixed' && value !== 'endUser') return;
	onSelect(value);
}

function onSelect(value: 'fixed' | 'endUser'): void {
	const asBoolean = value === 'endUser';
	if (asBoolean === props.modelValue) return;
	emit('update:modelValue', asBoolean);
}
</script>

<template>
	<div :class="$style.container" data-test-id="credential-type-selector">
		<div :class="$style.header">
			<N8nText size="medium" :bold="true">
				{{ i18n.baseText('credentialEdit.credentialConfig.credentialType.title') }}
			</N8nText>
			<N8nPreviewBadge size="xxsmall" />
			<N8nTooltip v-if="infoTip" placement="top">
				<template #content>
					<div>
						{{ infoTip }}
						<N8nLink bold :to="END_USER_CREDENTIALS_DOCS_URL" size="small">
							{{ i18n.baseText('generic.learnMore') }}
						</N8nLink>
					</div>
				</template>
				<N8nIcon icon="circle-help" size="small" color="text-light" />
			</N8nTooltip>
		</div>

		<N8nTooltip :disabled="!disabled" placement="top">
			<template #content>
				{{ i18n.baseText('credentialEdit.credentialConfig.credentialType.disabledTooltip') }}
			</template>
			<N8nCombobox2
				ref="selectRef"
				:model-value="selected"
				:items="typeItems"
				:disabled="disabled"
				:teleported="false"
				ignore-filter
				open-on-click
				size="large"
				:aria-label="i18n.baseText('credentialEdit.credentialConfig.credentialType.title')"
				data-test-id="credential-type-select"
				@click="focusSelect"
				@update:model-value="onTypeChange"
			>
				<template #item-leading="{ item, ui }">
					<N8nIcon
						:class="ui.class"
						:icon="optionByValue(item.value)?.icon ?? 'key-round'"
						size="small"
					/>
				</template>
				<template #item-label="{ item }">
					<div :class="$style.option" :data-test-id="`credential-type-option-${item.value}`">
						<N8nText size="medium" :bold="true">{{ item.label }}</N8nText>
						<N8nText size="small" color="text-light" :class="$style.optionSubtitle">
							{{ optionByValue(item.value)?.subtitle }}
						</N8nText>
					</div>
				</template>
			</N8nCombobox2>
		</N8nTooltip>
	</div>
</template>

<style lang="scss" module>
.container {
	display: flex;
	flex-direction: column;
	// Matches the label-to-input gap of medium N8nInputLabel fields in the modal.
	gap: var(--spacing--2xs);
}

.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.option {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.optionSubtitle {
	display: block;
	white-space: normal;
}
</style>
