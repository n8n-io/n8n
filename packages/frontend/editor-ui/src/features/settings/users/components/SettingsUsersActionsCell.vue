<script lang="ts" setup>
import { computed } from 'vue';
import type { UsersList } from '@n8n/api-types';
import type { ActionDropdownItem, UserAction } from '@n8n/design-system';
import type { IUser } from '@n8n/rest-api-client/api/users';

import { N8nActionDropdown } from '@n8n/design-system';
const props = defineProps<{
	data: UsersList['items'][number];
	actions: Array<UserAction<IUser>>;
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

const onUserAction = (action: string) => {
	emit('action', {
		action,
		userId: props.data.id,
	});
};
</script>

<template>
	<div>
		<N8nActionDropdown
			v-if="props.data.signInType !== 'ldap' && dropdownItems.length > 0"
			placement="bottom"
			:items="dropdownItems"
			activator-theme="dark"
			@select="onUserAction"
		/>
	</div>
</template>
