<script setup lang="ts">
import { VIEWS } from '@n8n/frontend-constants/views';
import { useRolesStore } from '@n8n/stores/roles.store';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nText,
	N8nUserInfo,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import type { RoleProjectMembersResponse } from '@n8n/api-types';

const props = defineProps<{
	open: boolean;
	roleSlug: string;
	projectId: string;
	projectName: string;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
}>();

const rolesStore = useRolesStore();
const i18n = useI18n();
const router = useRouter();

const membersData = ref<RoleProjectMembersResponse>({ members: [] });
const isLoading = ref(false);

watch(
	() => props.open,
	async (isOpen) => {
		if (!isOpen) return;

		isLoading.value = true;
		try {
			membersData.value = await rolesStore.fetchRoleProjectMembers(props.roleSlug, props.projectId);
		} finally {
			isLoading.value = false;
		}
	},
	{ immediate: true },
);

const roleDisplayNameMap = computed(() => {
	const allRoles = [
		...rolesStore.roles.global,
		...rolesStore.roles.project,
		...rolesStore.roles.credential,
		...rolesStore.roles.workflow,
	];
	return new Map(allRoles.map((r) => [r.slug, r.displayName]));
});

function getRoleDisplayName(slug: string): string {
	return roleDisplayNameMap.value.get(slug) ?? slug;
}

function navigateToProjectSettings() {
	emit('update:open', false);
	void router.push({
		name: VIEWS.PROJECT_SETTINGS,
		params: { projectId: props.projectId, section: 'members' },
	});
}
</script>

<template>
	<N8nDialog :open="open" size="medium" @update:open="emit('update:open', $event)">
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{
					i18n.baseText('projectRoles.assignments.membersModal.title', {
						interpolate: { projectName },
					})
				}}
			</N8nDialogTitle>
		</N8nDialogHeader>

		<N8nDialogBody :class="$style.body">
			<N8nLoading v-if="isLoading" :rows="3" />
			<div v-else :class="$style.memberList">
				<div v-for="member in membersData.members" :key="member.userId" :class="$style.memberRow">
					<N8nUserInfo
						:first-name="member.firstName"
						:last-name="member.lastName"
						:email="member.email"
					/>
					<N8nText :class="$style.roleLabel" color="text-light" size="small">
						{{ getRoleDisplayName(member.role) }}
					</N8nText>
				</div>
			</div>
		</N8nDialogBody>

		<N8nDialogFooter>
			<N8nButton variant="outline" @click="emit('update:open', false)">
				{{ i18n.baseText('projectRoles.assignments.membersModal.cancel') }}
			</N8nButton>
			<N8nButton @click="navigateToProjectSettings">
				{{ i18n.baseText('projectRoles.assignments.membersModal.manageMembers') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="css" module>
.body {
	max-height: 400px;
}

.memberList {
	display: flex;
	flex-direction: column;
}

.memberRow {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: var(--spacing--xs) 0;
	border-bottom: var(--border);
}

.memberRow:last-child {
	border-bottom: none;
}

.roleLabel {
	flex-shrink: 0;
	margin-left: var(--spacing--sm);
}
</style>
