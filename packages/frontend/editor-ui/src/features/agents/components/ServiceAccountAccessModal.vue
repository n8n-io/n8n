<script setup lang="ts">
/** The access of one service account, from the service accounts list. */
import { computed } from 'vue';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogHeader,
	N8nDialogTitle,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import { useUsersStore } from '@n8n/stores/users.store';

import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';

import { useServiceAccountAccess } from '../composables/useServiceAccountAccess';
import ServiceAccountAccessPanel from './ServiceAccountAccessPanel.vue';

const props = defineProps<{
	open: boolean;
	/** Null while no account is selected. The agent fields enable the manage actions. */
	account: {
		accountId: string;
		name: string;
		agentId?: string | null;
		projectId?: string | null;
	} | null;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
}>();

const i18n = useI18n();
const usersStore = useUsersStore();
const sourceControlStore = useSourceControlStore();

const { access, loading, loadFailed, busy, load, onDelete, onMove, onToggleFullAccess } =
	useServiceAccountAccess(computed(() => (props.open ? props.account : null)));

// The list is for instance owners and admins, who hold `project:update` everywhere.
// Only an agent of a project has manage actions.
const canManage = computed(
	() =>
		!sourceControlStore.preferences.branchReadOnly &&
		Boolean(props.account?.agentId && props.account.projectId) &&
		Boolean(getResourcePermissions(usersStore.currentUser?.globalScopes).project.update),
);
</script>

<template>
	<N8nDialog :open="open" size="medium" @update:open="emit('update:open', $event)">
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{
					i18n.baseText('agents.access.modal.title', {
						interpolate: { name: account?.name ?? '' },
					})
				}}
			</N8nDialogTitle>
		</N8nDialogHeader>
		<N8nDialogBody :class="$style.body" data-testid="service-account-access-modal">
			<N8nLoading
				v-if="loading && !access"
				:rows="3"
				animated
				data-testid="service-account-access-modal-loading"
			/>
			<N8nCallout
				v-else-if="loadFailed && !access"
				theme="danger"
				slim
				data-testid="service-account-access-modal-error"
			>
				{{ i18n.baseText('agents.access.load.error') }}
				<template #trailingContent>
					<N8nButton variant="ghost" size="small" @click="load">
						{{ i18n.baseText('agents.access.retry') }}
					</N8nButton>
				</template>
			</N8nCallout>
			<ServiceAccountAccessPanel
				v-else-if="access"
				:access="access"
				:can-manage="canManage"
				:busy="busy"
				@delete="onDelete"
				@move="onMove"
				@toggle-full-access="onToggleFullAccess"
			/>
		</N8nDialogBody>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	max-height: 70vh;
	overflow-y: auto;
}
</style>
