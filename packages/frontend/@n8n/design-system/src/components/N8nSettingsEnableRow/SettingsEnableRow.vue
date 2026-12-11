<script setup lang="ts">
import { computed, useId } from 'vue';

import N8nEnterpriseReadinessBadge from '../EnterpriseReadinessBadge/EnterpriseReadinessBadge.vue';
import N8nPreviewBadge from '../PreviewBadge/PreviewBadge.vue';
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
	<div :class="$style.row">
		<div :class="[$style.text, hasBadges && $style.withBadges]">
			<div :class="$style.header">
				<label :for="switchId">
					<N8nText :class="$style.title" bold size="medium" color="text-dark">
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
			<label :for="switchId">
				<N8nText :class="$style.description" size="small" color="text-light">
					{{ description }}
				</N8nText>
			</label>
			<N8nText
				v-if="disabledReason"
				:id="disabledReasonId"
				size="small"
				color="text-light"
				data-test-id="settings-enable-row-disabled-reason"
			>
				{{ disabledReason }}
			</N8nText>
		</div>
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
		<span :class="$style.divider" data-test-id="settings-row-divider" aria-hidden="true" />
	</div>
</template>

<style lang="scss" module>
@use '../../css/mixins/breakpoints' as breakpoints;

.row {
	position: relative;
	display: flex;
	flex-direction: row;
	flex-wrap: nowrap;
	align-items: center;
	justify-content: space-between;
	column-gap: var(--spacing--2xs);
	row-gap: var(--spacing--xs);
	padding: var(--spacing--sm);

	@include breakpoints.breakpoint('xs-only') {
		flex-wrap: wrap;
	}
}

.text {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);

	&.withBadges {
		gap: var(--spacing--2xs);
	}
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

.badges {
	display: inline-flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--4xs);
}

.divider {
	position: absolute;
	bottom: 0;
	left: var(--spacing--sm);
	right: var(--spacing--sm);
	height: 1px;
	background: var(--border-color--subtle);
}
</style>
