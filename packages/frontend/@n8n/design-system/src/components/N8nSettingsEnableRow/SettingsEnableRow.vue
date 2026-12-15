<script setup lang="ts">
import { computed, useId } from 'vue';

import N8nEnterpriseReadinessBadge from '../EnterpriseReadinessBadge/EnterpriseReadinessBadge.vue';
import N8nPreviewBadge from '../PreviewBadge/PreviewBadge.vue';
import { N8nItem } from '../N8nItem';
import N8nSwitch from '../N8nSwitch';
import N8nText from '../N8nText';
import N8nTooltip from '../N8nTooltip';

export interface SettingsEnableRowProps {
	/** Row title. The switch uses it as its accessible name. */
	title: string;
	/** Short description under the title. */
	description: string;
	/**
	 * Disables the switch.
	 * @default false
	 */
	disabled?: boolean;
	/**
	 * Why the switch is disabled. Shows under the description and in a tooltip on the
	 * switch, and describes the switch for screen readers. Nothing shows when unset.
	 */
	disabledReason?: string;
	/** Test id for the switch. */
	switchTestId?: string;
	/**
	 * Shows the Preview badge beside the title.
	 * @default false
	 */
	showPreviewBadge?: boolean;
	/**
	 * Shows the Limited enterprise support badge beside the title.
	 * @default false
	 */
	showEnterpriseReadinessBadge?: boolean;
	/**
	 * Whether the setting is on.
	 * The parent owns this value.
	 * @default false
	 */
	enabled?: boolean;
}

export interface SettingsEnableRowEmits {
	/**
	 * The user turned the setting on or off.
	 * The payload is the next value.
	 */
	'update:enabled': [value: boolean];
}

defineOptions({ name: 'N8nSettingsEnableRow' });

const props = withDefaults(defineProps<SettingsEnableRowProps>(), {
	disabled: false,
	disabledReason: undefined,
	switchTestId: undefined,
	showPreviewBadge: false,
	showEnterpriseReadinessBadge: false,
	enabled: false,
});

const emit = defineEmits<SettingsEnableRowEmits>();

const switchId = useId();
const disabledReasonId = useId();
const hasBadges = computed(() => props.showPreviewBadge || props.showEnterpriseReadinessBadge);

const settingsSwitchProps = {
	size: 'small',
} as const;

function onEnabledChange(value: boolean) {
	emit('update:enabled', value);
}
</script>

<template>
	<div :class="$style.row" data-item>
		<N8nItem size="medium" :description-lines="3">
			<template #title>
				<div :class="[$style.header, { [$style.disabled]: disabled }]">
					<label :for="switchId">
						<N8nText :class="$style.title" bold step="sm" color="text-dark">
							{{ title }}
						</N8nText>
					</label>
					<span v-if="hasBadges" :class="$style.badges">
						<N8nPreviewBadge
							v-if="showPreviewBadge"
							data-test-id="settings-enable-row-preview-badge"
						/>
						<N8nEnterpriseReadinessBadge
							v-if="showEnterpriseReadinessBadge"
							data-test-id="settings-enable-row-enterprise-readiness-badge"
						/>
					</span>
				</div>
			</template>
			<template #description>
				<label :for="switchId" :class="[$style.block, { [$style.disabled]: disabled }]">
					<N8nText :class="$style.description" step="sm" color="text-light">
						{{ description }}
					</N8nText>
				</label>
				<N8nText
					v-if="disabledReason"
					:id="disabledReasonId"
					:class="$style.block"
					step="sm"
					color="text-light"
					data-test-id="settings-enable-row-disabled-reason"
				>
					{{ disabledReason }}
				</N8nText>
			</template>
			<template #actions>
				<N8nTooltip :disabled="!disabledReason" :content="disabledReason">
					<N8nSwitch
						v-bind="settingsSwitchProps"
						:id="switchId"
						:model-value="enabled"
						:disabled="disabled"
						:aria-label="title"
						:aria-describedby="disabledReason ? disabledReasonId : undefined"
						:data-test-id="switchTestId"
						@update:model-value="onEnabledChange"
					/>
				</N8nTooltip>
			</template>
		</N8nItem>
	</div>
</template>

<style lang="scss" module>
.row {
	position: relative;
	width: 100%;
}

.header {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--3xs);
}

.title,
.description {
	cursor: pointer;
}

.block {
	display: block;
}

.disabled {
	opacity: 0.5;

	.title,
	.description {
		cursor: default;
	}
}

.badges {
	display: inline-flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--4xs);
}
</style>
