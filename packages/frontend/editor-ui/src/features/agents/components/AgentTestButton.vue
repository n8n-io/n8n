<script setup lang="ts">
import { computed } from 'vue';
import type { AgentConfigValidationIssue } from '@n8n/api-types';
import { N8nActionDropdown, N8nButton, N8nIconButton } from '@n8n/design-system';
import type { ActionDropdownItem } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import type { AgentScheduleTestItem, AgentTaskTestRequest } from '../types';
import AgentValidationTooltip from './AgentValidationTooltip.vue';

const props = withDefaults(
	defineProps<{
		isRunnable: boolean;
		isPreviewOpen?: boolean;
		disabledReason?: string;
		iconOnly?: boolean;
		variant?: 'outline' | 'ghost' | 'solid';
		validationIssues?: AgentConfigValidationIssue[];
		testId?: string;
		/** Saved schedules to test. With any, the button gets a menu to test one of them. */
		schedules?: AgentScheduleTestItem[];
		/** Blocks testing a schedule, for example while one is being removed. */
		schedulesDisabled?: boolean;
	}>(),
	{
		isPreviewOpen: false,
		iconOnly: false,
		variant: 'outline',
		validationIssues: () => [],
		testId: undefined,
		schedules: () => [],
		schedulesDisabled: false,
	},
);

const emit = defineEmits<{
	'open-preview': [];
	'close-preview': [];
	'test-schedule': [request: AgentTaskTestRequest];
}>();

const i18n = useI18n();
const isNotReady = computed(() => !props.isRunnable || Boolean(props.disabledReason));
const isDisabled = computed(() => !props.isPreviewOpen && isNotReady.value);
const hasSchedules = computed(() => props.schedules.length > 0);
const label = computed(() =>
	props.isPreviewOpen
		? i18n.baseText('agents.builder.preview.close.ariaLabel' as BaseTextKey)
		: i18n.baseText('agents.builder.preview.button' as BaseTextKey),
);
const disabledTooltip = computed(
	() =>
		props.disabledReason ?? i18n.baseText('agents.builder.preview.disabledTooltip' as BaseTextKey),
);

const SCHEDULE_ITEM_PREFIX = 'schedule:';
const AGENT_ITEM_ID = 'agent';

const menuItems = computed<Array<ActionDropdownItem<string>>>(() => {
	const scheduleDisabled = props.schedulesDisabled || isNotReady.value;
	return [
		{
			id: AGENT_ITEM_ID,
			label: i18n.baseText('agents.builder.preview.button' as BaseTextKey),
			disabled: isNotReady.value,
			tooltip: isNotReady.value ? disabledTooltip.value : undefined,
		},
		...props.schedules.map((schedule, index) => ({
			id: `${SCHEDULE_ITEM_PREFIX}${schedule.id}`,
			label: i18n.baseText('agents.builder.tasks.test.menuItem' as BaseTextKey, {
				interpolate: { name: schedule.name },
			}),
			divided: index === 0,
			disabled: scheduleDisabled,
			tooltip: isNotReady.value ? disabledTooltip.value : undefined,
		})),
	];
});

function onClick() {
	if (props.isPreviewOpen) {
		emit('close-preview');
		return;
	}

	if (!isDisabled.value) emit('open-preview');
}

function onMenuSelect(id: string) {
	if (id === AGENT_ITEM_ID) {
		if (!isNotReady.value) emit('open-preview');
		return;
	}

	if (props.schedulesDisabled || isNotReady.value) return;
	const schedule = props.schedules.find(
		(candidate) => `${SCHEDULE_ITEM_PREFIX}${candidate.id}` === id,
	);
	if (!schedule) return;
	emit('test-schedule', { objective: schedule.objective, taskId: schedule.id, source: 'schedule' });
}
</script>

<template>
	<div :class="[$style.root, { [$style.group]: hasSchedules }]">
		<AgentValidationTooltip
			:disabled="!isDisabled && !props.iconOnly"
			:fallback="isDisabled ? disabledTooltip : label"
			action="preview"
			:issues="isDisabled && !props.disabledReason ? props.validationIssues : []"
		>
			<N8nButton
				:variant="props.iconOnly ? 'outline' : props.variant"
				size="medium"
				icon="flask-conical"
				:label="props.iconOnly ? undefined : label"
				:aria-label="label"
				:icon-only="props.iconOnly"
				:aria-pressed="props.iconOnly ? props.isPreviewOpen : undefined"
				:data-state="props.iconOnly ? (props.isPreviewOpen ? 'on' : 'off') : undefined"
				:class="{
					[$style.pressed]: props.iconOnly && props.isPreviewOpen,
					[$style.groupButtonStart]: hasSchedules,
				}"
				:disabled="isDisabled"
				focusable-when-disabled
				:data-testid="props.testId"
				@click="onClick"
			/>
		</AgentValidationTooltip>
		<N8nActionDropdown
			v-if="hasSchedules"
			:items="menuItems"
			placement="bottom-end"
			data-test-id="agent-test-schedules-dropdown"
			@select="onMenuSelect"
		>
			<template #activator>
				<N8nIconButton
					:class="$style.groupButtonEnd"
					:variant="props.iconOnly ? 'outline' : props.variant"
					icon="chevron-down"
					:aria-label="i18n.baseText('agents.builder.tasks.test.menuAriaLabel' as BaseTextKey)"
					data-testid="agent-test-schedules-trigger"
				/>
			</template>
		</N8nActionDropdown>
	</div>
</template>

<style lang="scss" module>
/* Without schedules the wrapper adds no box, so the button lays out as before. */
.root {
	display: contents;
}

.group {
	display: inline-flex;
}

.pressed[aria-pressed='true'] {
	background-color: var(--button--color--background-active);
	box-shadow:
		inset var(--button--border--shadow--active),
		var(--button--shadow--active);
}

.groupButtonStart,
.groupButtonStart:disabled,
.groupButtonStart:hover:disabled {
	border-start-end-radius: 0;
	border-end-end-radius: 0;
}

.groupButtonEnd {
	border-start-start-radius: 0;
	border-end-start-radius: 0;
	margin-inline-start: -1px;
}
</style>
