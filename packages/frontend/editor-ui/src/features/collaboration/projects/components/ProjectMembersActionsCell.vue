<script lang="ts" setup>
import { computed } from 'vue';
import type { ProjectMemberData } from '../projects.types';
import type { ActionDropdownItem, UserAction } from '@n8n/design-system';

import { N8nActionDropdown } from '@n8n/design-system';
const props = defineProps<{
	data: ProjectMemberData;
	actions: Array<UserAction<ProjectMemberData>>;
}>();

const emit = defineEmits<{
	action: [value: { action: string; userId: string }];
}>();

const dropdownItems = computed<Array<ActionDropdownItem<string>>>(() =>
	props.actions.map((action) => ({
		id: action.value,
		label: action.label,
		disabled: action.disabled,
		divided: action.divided,
		tooltip: action.tooltip,
		trailingIcon: action.type === 'external-link' ? 'external-link' : undefined,
	})),
);

const onAction = (action: string) => {
	emit('action', { action, userId: props.data.id });
};
</script>

<template>
	<N8nActionDropdown
		v-if="dropdownItems.length > 0"
		placement="bottom"
		:items="dropdownItems"
		activator-theme="dark"
		:modal="false"
		@select="onAction"
	/>
</template>
