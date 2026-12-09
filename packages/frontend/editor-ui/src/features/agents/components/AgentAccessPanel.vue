<script setup lang="ts">
/** Loads the access of the agent's service account and handles its actions. */
import { computed, ref, watch } from 'vue';
import type { ServiceAccountAccessResponse, ServiceAccountOwnedResource } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nCallout, N8nLoading } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';

import { useMessage } from '@/app/composables/useMessage';
import { MODAL_CONFIRM } from '@/app/constants';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';

import {
	deleteAgentOwnedResource,
	getAgentAccess,
	moveAgentOwnedResource,
	setAgentPersonalProjectAccess,
} from '../composables/useAgentApi';
import AgentPanel from './AgentPanel.vue';
import ServiceAccountAccessPanel from './ServiceAccountAccessPanel.vue';

const props = defineProps<{
	projectId: string;
	agentId: string;
}>();

const i18n = useI18n();
const toast = useToast();
const message = useMessage();
const rootStore = useRootStore();
const usersStore = useUsersStore();
const projectsStore = useProjectsStore();
const sourceControlStore = useSourceControlStore();

const access = ref<ServiceAccountAccessResponse | null>(null);
const loading = ref(false);
const loadFailed = ref(false);
const busy = ref(false);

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

async function load() {
	const { projectId, agentId } = props;
	loading.value = true;
	loadFailed.value = false;
	try {
		const response = await getAgentAccess(rootStore.restApiContext, projectId, agentId);
		// The user opened another agent before the request finished.
		if (props.agentId !== agentId) return;
		access.value = response;
	} catch (error) {
		if (props.agentId !== agentId) return;
		loadFailed.value = true;
		toast.showError(error, i18n.baseText('agents.access.load.error'));
	} finally {
		if (props.agentId === agentId) loading.value = false;
	}
}

watch(
	() => [props.projectId, props.agentId] as const,
	() => {
		access.value = null;
		busy.value = false;
		void load();
	},
	{ immediate: true },
);

async function runAction(action: () => Promise<void>, errorKey: BaseTextKey) {
	if (busy.value) return;
	const { agentId } = props;
	busy.value = true;
	try {
		await action();
	} catch (error) {
		if (props.agentId === agentId) toast.showError(error, i18n.baseText(errorKey));
	} finally {
		if (props.agentId === agentId) busy.value = false;
	}
}

async function onDelete(resource: ServiceAccountOwnedResource) {
	const choice = await message.confirm(
		i18n.baseText(`agents.access.delete.message.${resource.resourceType}`),
		i18n.baseText('agents.access.delete.title', { interpolate: { name: resource.name } }),
		{
			type: 'warning',
			confirmButtonText: i18n.baseText(`agents.access.delete.confirm.${resource.resourceType}`),
			cancelButtonText: i18n.baseText('agents.access.delete.cancel'),
		},
	);
	if (choice !== MODAL_CONFIRM) return;
	const { projectId, agentId } = props;
	await runAction(async () => {
		await deleteAgentOwnedResource(rootStore.restApiContext, projectId, agentId, resource);
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('agents.access.delete.success', {
				interpolate: { name: resource.name },
			}),
		});
		await load();
	}, 'agents.access.delete.error');
}

async function onMove(resource: ServiceAccountOwnedResource) {
	const { projectId, agentId } = props;
	await runAction(async () => {
		await moveAgentOwnedResource(rootStore.restApiContext, projectId, agentId, resource);
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('agents.access.move.success', {
				interpolate: { name: resource.name },
			}),
		});
		await load();
	}, 'agents.access.move.error');
}

async function onToggleFullAccess(fullAccess: boolean) {
	const { projectId, agentId } = props;
	await runAction(async () => {
		const response = await setAgentPersonalProjectAccess(
			rootStore.restApiContext,
			projectId,
			agentId,
			fullAccess,
		);
		if (props.agentId === agentId) access.value = response;
	}, 'agents.access.personalProject.error');
}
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
