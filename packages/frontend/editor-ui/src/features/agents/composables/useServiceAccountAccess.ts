import { ref, watch, type Ref } from 'vue';
import type { ServiceAccountAccessResponse, ServiceAccountOwnedResource } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';

import { useMessage } from '@/app/composables/useMessage';
import { MODAL_CONFIRM } from '@/app/constants';

import {
	deleteAgentOwnedResource,
	getAgentAccess,
	getServiceAccountAccess,
	moveAgentOwnedResource,
	setAgentPersonalProjectAccess,
} from './useAgentApi';

/**
 * Whose access to load. With `projectId` and `agentId`, the agent endpoint
 * serves it and the manage actions work. With only `accountId`, the service
 * account endpoint serves it, read-only.
 */
export interface ServiceAccountAccessTarget {
	accountId?: string | null;
	agentId?: string | null;
	projectId?: string | null;
}

/** Loads the access of a service account and runs the actions of the access panel. */
export function useServiceAccountAccess(target: Ref<ServiceAccountAccessTarget | null>) {
	const i18n = useI18n();
	const toast = useToast();
	const message = useMessage();
	const rootStore = useRootStore();

	const access = ref<ServiceAccountAccessResponse | null>(null);
	const loading = ref(false);
	const loadFailed = ref(false);
	const busy = ref(false);

	const keyOf = (value: ServiceAccountAccessTarget | null) =>
		value ? `${value.accountId ?? ''}:${value.projectId ?? ''}:${value.agentId ?? ''}` : '';
	// The user opened another account before a request finished: drop its result.
	const isCurrent = (key: string) => keyOf(target.value) === key;

	function managed(value: ServiceAccountAccessTarget | null) {
		return value?.projectId && value.agentId
			? { projectId: value.projectId, agentId: value.agentId }
			: null;
	}

	async function load() {
		const current = target.value;
		if (!current) return;
		const key = keyOf(current);
		loading.value = true;
		loadFailed.value = false;
		try {
			const agent = managed(current);
			const response = agent
				? await getAgentAccess(rootStore.restApiContext, agent.projectId, agent.agentId)
				: current.accountId
					? await getServiceAccountAccess(rootStore.restApiContext, current.accountId)
					: null;
			if (!isCurrent(key)) return;
			access.value = response;
		} catch (error) {
			if (!isCurrent(key)) return;
			loadFailed.value = true;
			toast.showError(error, i18n.baseText('agents.access.load.error'));
		} finally {
			if (isCurrent(key)) loading.value = false;
		}
	}

	watch(
		target,
		() => {
			access.value = null;
			busy.value = false;
			void load();
		},
		{ immediate: true },
	);

	async function runAction(action: () => Promise<void>, errorKey: BaseTextKey) {
		if (busy.value) return;
		const key = keyOf(target.value);
		busy.value = true;
		try {
			await action();
		} catch (error) {
			if (isCurrent(key)) toast.showError(error, i18n.baseText(errorKey));
		} finally {
			if (isCurrent(key)) busy.value = false;
		}
	}

	async function onDelete(resource: ServiceAccountOwnedResource) {
		const agent = managed(target.value);
		if (!agent) return;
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
		await runAction(async () => {
			await deleteAgentOwnedResource(
				rootStore.restApiContext,
				agent.projectId,
				agent.agentId,
				resource,
			);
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
		const agent = managed(target.value);
		if (!agent) return;
		await runAction(async () => {
			await moveAgentOwnedResource(
				rootStore.restApiContext,
				agent.projectId,
				agent.agentId,
				resource,
			);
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
		const agent = managed(target.value);
		if (!agent) return;
		const key = keyOf(target.value);
		await runAction(async () => {
			const response = await setAgentPersonalProjectAccess(
				rootStore.restApiContext,
				agent.projectId,
				agent.agentId,
				fullAccess,
			);
			if (isCurrent(key)) access.value = response;
		}, 'agents.access.personalProject.error');
	}

	return { access, loading, loadFailed, busy, load, onDelete, onMove, onToggleFullAccess };
}
