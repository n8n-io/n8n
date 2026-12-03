import type { CredentialTypeAvailability } from '@n8n/api-types';
import { toValue, watch, type MaybeRefOrGetter } from 'vue';

import {
	getCredentialTypeRestriction,
	getNodeTypeRestriction,
	type TypeRestriction,
} from './useNodeTypeRestriction';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';

/**
 * The entry point for a surface that lists, adds or configures node or credential types. It
 * loads the policies of `projectId`. The store holds one project, so while another project is
 * loaded every lookup here reports no restriction.
 *
 * Pass `workflowId` for a saved workflow whose home project is `projectId`: the policies are
 * then read through the workflow, which a user without a role in the project may still open.
 * The store forgets that workflow when it changes or the surface unmounts.
 */
export function useTypeAvailability(
	projectId: MaybeRefOrGetter<string | null | undefined>,
	workflowId?: MaybeRefOrGetter<string | null | undefined>,
) {
	const store = useTypeAvailabilityPoliciesStore();

	watch(
		() => [toValue(projectId), toValue(workflowId)] as const,
		([id, workflow], _previous, onCleanup) => {
			if (!id) return;
			if (!workflow) {
				void store.fetchForProject(id);
				return;
			}

			void store.fetchForProject(id, { workflowId: workflow });
			onCleanup(() => store.forgetWorkflow(id, workflow));
		},
		{ immediate: true },
	);

	const isLoadedForProject = () => {
		const id = toValue(projectId);
		return !!id && store.loadedProjectId === id;
	};

	function nodeTypeRestriction(nodeType: string): TypeRestriction | null {
		return isLoadedForProject() ? getNodeTypeRestriction(nodeType) : null;
	}

	function credentialTypeRestriction(credentialType: string): CredentialTypeAvailability | null {
		return isLoadedForProject() ? getCredentialTypeRestriction(credentialType) : null;
	}

	return { nodeTypeRestriction, credentialTypeRestriction };
}
