<script lang="ts" setup>
import { isPersonalProjectOwnerRole } from '@/app/utils/typeGuards';
import type { AllRolesMap, Role } from '@n8n/permissions';
import { computed } from 'vue';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { hasPermission } from '@/app/utils/rbac/permissions';
import type { ProjectMemberData } from '../projects.types';
import { RoleSelectDropdown } from '@n8n/frontend-module-roles';

const props = defineProps<{
	data: ProjectMemberData;
	roles: AllRolesMap['project'];
}>();

const emit = defineEmits<{
	'update:role': [payload: { role: Role['slug']; userId: string }];
	'show-role-upgrade-dialog': [];
}>();

const settingsStore = useSettingsStore();

const selectedRole = computed(() => props.roles.find((role) => role.slug === props.data.role));
const isEditable = computed(() => !isPersonalProjectOwnerRole(props.data.role));

const hasCustomRolesLicense = computed(() => settingsStore.isCustomRolesFeatureEnabled);
const canManageRoles = computed(() => hasPermission(['rbac'], { rbac: { scope: 'role:manage' } }));

const systemRoles = computed(() => props.roles.filter((role) => role.systemRole));
const customRoles = computed(() => props.roles.filter((role) => !role.systemRole));

const onRoleUpdate = (role: string) => {
	emit('update:role', { role: role as Role['slug'], userId: props.data.id });
};
</script>

<template>
	<RoleSelectDropdown
		v-if="isEditable"
		:system-roles="systemRoles"
		:custom-roles="customRoles"
		:current-role="data.role"
		:has-custom-roles-license="hasCustomRolesLicense"
		:can-manage-roles="canManageRoles"
		:add-custom-role-route-name="VIEWS.PROJECT_NEW_ROLE"
		test-id="project-member-role-dropdown"
		@update:role="onRoleUpdate"
		@system-role-upgrade-needed="emit('show-role-upgrade-dialog')"
	/>
	<span v-else>{{ selectedRole?.displayName }}</span>
</template>
