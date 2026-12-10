<script setup lang="ts">
/** Loads the access of the agent's service account and handles its actions. */
import { computed } from 'vue';
import { N8nButton, N8nCallout } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import { useUsersStore } from '@n8n/stores/users.store';

import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';

import { useServiceAccountAccess } from '../composables/useServiceAccountAccess';
import AgentPanel from './AgentPanel.vue';
import ServiceAccountAccessPanel from './ServiceAccountAccessPanel.vue';

const props = defineProps<{
	projectId: string;
	agentId: string;
}>();

const i18n = useI18n();
const usersStore = useUsersStore();
const projectsStore = useProjectsStore();
const sourceControlStore = useSourceControlStore();

const { access, loading, loadFailed, busy, load, onDelete, onMove, onToggleFullAccess } =
	useServiceAccountAccess(computed(() => ({ projectId: props.projectId, agentId: props.agentId })));

// Project admins and instance owners and admins hold `project:update`.
const canManage = computed(() => {
	if (sourceControlStore.preferences.branchReadOnly) return false;
	if (getResourcePermissions(usersStore.currentUser?.globalScopes).project.update) return true;
	const project =
		projectsStore.currentProject?.id === props.projectId
			? projectsStore.currentProject
			: projectsStore.myProjects.find((item) => item.id === props.projectId);
	return Boolean(getResourcePermissions(project?.scopes).project.update);
});
</script>

<template>
	<AgentPanel
		:header="i18n.baseText('agents.access.title')"
		:description="i18n.baseText('agents.access.description')"
		data-testid="agent-access-panel"
	>
		<N8nLoading v-if="loading && !access" :rows="3" animated data-testid="agent-access-loading" />
		<N8nCallout
			v-else-if="loadFailed && !access"
			theme="danger"
			slim
			data-testid="agent-access-error"
		>
			{{ i18n.baseText('agents.access.load.error') }}
			<template #trailingContent>
				<N8nButton variant="ghost" size="small" data-testid="agent-access-retry" @click="load">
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
	</AgentPanel>
</template>
