import type { InstanceTypeAccess, InstanceTypeAccessResponse, PolicyAction } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { isCommunityPackageName } from 'n8n-workflow';
import { defineStore } from 'pinia';

import { useTypeProjectPolicies } from './useTypeProjectPolicies';
import type { CommunityNodeInfo } from '../policy-access/communityNode';
import { usePolicyAccessState, type TypeAccessSnapshot } from '../policy-access/policyAccessState';
import { loadMissingUsage as loadMissing, useTypeUsage } from '../policy-access/useTypeUsage';
import {
	fetchCredentialTypeUsage,
	fetchInstancePolicy,
	fetchInstanceAccess,
	fetchNodeTypeUsage,
	fetchTypeProjectPolicies,
	setInstanceTypeAccess,
	type InstancePolicy,
} from '../type-availability-policies.api';
import {
	INSTANCE_POLICY_STORE_ID,
	type RestrictedTypeKind,
} from '../type-availability-policies.constants';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';

export type InstanceTypeAccessEntry = InstanceTypeAccess & { community?: CommunityNodeInfo };

// One map for installed and uninstalled types, so that the table and the details dialog find both.
function toTypeAccess(
	response: InstanceTypeAccessResponse,
): TypeAccessSnapshot<InstanceTypeAccessEntry> {
	const types = new Map<string, InstanceTypeAccessEntry>();

	for (const type of response.types) {
		// A generated tool variant has the name of its package too.
		types.set(
			type.name,
			isCommunityPackageName(type.name) ? { ...type, community: { installed: true } } : type,
		);
	}
	for (const {
		displayName,
		icon,
		iconUrl,
		iconColor,
		...type
	} of response.uninstalledCommunityTypes ?? []) {
		types.set(type.name, {
			...type,
			community: { installed: false, displayName, icon, iconUrl, iconColor },
		});
	}

	return { version: response.version, types };
}

export const useInstancePolicyStore = defineStore(INSTANCE_POLICY_STORE_ID, () => {
	const rootStore = useRootStore();
	const typeAvailabilityStore = useTypeAvailabilityPoliciesStore();

	// Only this table lists the catalog, so the landing page reads without it.
	const accessQuery = (kind: RestrictedTypeKind) =>
		kind === 'node' ? { includeUninstalledCommunityTypes: true } : undefined;

	// Held here, because the Projects dialog of a tab reads the project names.
	const projectPolicies = {
		node: useTypeProjectPolicies(
			async () => await fetchTypeProjectPolicies(rootStore.restApiContext, 'node'),
		),
		credential: useTypeProjectPolicies(
			async () => await fetchTypeProjectPolicies(rootStore.restApiContext, 'credential'),
		),
	};

	// The instance source: the three `/instance` calls. The state itself does not know the scope.
	const state = usePolicyAccessState({
		readPolicy: async (kind): Promise<InstancePolicy<RestrictedTypeKind>> =>
			await fetchInstancePolicy(rootStore.restApiContext, kind),
		readAccess: async (kind) =>
			toTypeAccess(await fetchInstanceAccess(rootStore.restApiContext, kind, accessQuery(kind))),
		// The availability store holds the instance answer too, so a new instance policy refreshes it.
		// The project lists depend on it too: a project opts in only to a type that projects decide.
		onPolicyChanged: (kind) => {
			void typeAvailabilityStore.reload();
			void projectPolicies[kind].reload();
		},
		writeAccess: async (kind, changes, version) => {
			const { access, ...policy } = await setInstanceTypeAccess(
				rootStore.restApiContext,
				kind,
				{ changes: [...changes], version },
				accessQuery(kind),
			);
			return { policy, access: toTypeAccess(access) };
		},
	});

	// Held here and not in each tab, because an access dialog shows the usage of both kinds.
	const usage = {
		node: useTypeUsage(async () => await fetchNodeTypeUsage(rootStore.restApiContext)),
		credential: useTypeUsage(async () => await fetchCredentialTypeUsage(rootStore.restApiContext)),
	};

	const loadUsage = async (kind: RestrictedTypeKind) => await usage[kind].load();

	const loadMissingUsage = async (kinds: readonly RestrictedTypeKind[]) =>
		await loadMissing(usage, kinds);

	const usageOf = (kind: RestrictedTypeKind, typeName: string) => usage[kind].usageOf(typeName);

	const loadProjectPolicies = async (kind: RestrictedTypeKind) =>
		await projectPolicies[kind].load();

	const restrictedByOf = (kind: RestrictedTypeKind, typeName: string, access: PolicyAction) =>
		projectPolicies[kind].restrictedByOf(typeName, access);

	const projectOf = (kind: RestrictedTypeKind, projectId: string) =>
		projectPolicies[kind].projectOf(projectId);

	const projectCountOf = (kind: RestrictedTypeKind) => projectPolicies[kind].projectCount.value;

	return {
		policies: state.policies,
		loadStates: state.loadStates,
		notEditable: state.notEditable,
		typeAccess: state.typeAccess,
		accessLoading: state.accessLoading,
		load: state.load,
		loadAccess: state.loadAccess,
		loadUsage,
		loadMissingUsage,
		usageOf,
		loadProjectPolicies,
		restrictedByOf,
		projectOf,
		projectCountOf,
		setAccess: state.setAccess,
		pendingAccess: state.pendingAccess,
		isCurrent: state.isCurrent,
	};
});
