import type { ProjectTypeAccess, SetProjectTypeAccessDto, TypeAccessChange } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { computed, markRaw, ref, shallowRef } from 'vue';

import { toTypeAccessSnapshot, usePolicyAccessState } from '../policy-access/policyAccessState';
import { usePendingTypeAccess } from '../policy-access/usePendingTypeAccess';
import { loadMissingUsage as loadMissing, useTypeUsage } from '../policy-access/useTypeUsage';
import {
	fetchProjectAccess,
	fetchProjectPolicy,
	fetchProjectTypeUsage,
	setProjectTypeAccess,
	type ProjectPolicy,
} from '../type-availability-policies.api';
import {
	POLICY_KINDS,
	PROJECT_POLICY_STORE_ID,
	type RestrictedTypeKind,
} from '../type-availability-policies.constants';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';

/** A project policy never delegates a type: no scope is narrower than a project. */
function toProjectChanges(
	changes: readonly TypeAccessChange[],
): SetProjectTypeAccessDto['changes'] {
	return changes.map(({ type, access }) => {
		if (access === 'delegate') throw new Error('A project policy cannot delegate a type');
		return { type, access };
	});
}

/** The policy and the access of the types of one team project, for the page that shows it. */
export const useProjectPolicyStore = defineStore(PROJECT_POLICY_STORE_ID, () => {
	const rootStore = useRootStore();
	const typeAvailabilityStore = useTypeAvailabilityPoliciesStore();
	const projectId = ref<string | null>(null);

	function currentProjectId(): string {
		if (projectId.value === null) throw new Error('No project policy is open');
		return projectId.value;
	}

	// The project source: the calls of one project. The state itself does not know the scope.
	const state = usePolicyAccessState<ProjectPolicy<RestrictedTypeKind>, ProjectTypeAccess>({
		readPolicy: async (kind) =>
			await fetchProjectPolicy(rootStore.restApiContext, currentProjectId(), kind),
		readAccess: async (kind) => {
			const { projectVersion, types } = await fetchProjectAccess(
				rootStore.restApiContext,
				kind,
				currentProjectId(),
			);
			// The write checks the version of the project policy, so that is the version of the access.
			return toTypeAccessSnapshot(projectVersion, types);
		},
		// The availability store holds one project. It reloads only when that project is the one saved.
		onPolicyChanged: () => {
			if (typeAvailabilityStore.requestedProjectId === projectId.value) {
				void typeAvailabilityStore.reload();
			}
		},
		writeAccess: async (kind, changes, version) =>
			await setProjectTypeAccess(rootStore.restApiContext, kind, currentProjectId(), {
				changes: toProjectChanges(changes),
				version,
			}),
	});

	// The table and the access dialog share the picks of each kind, so both show a change that saves.
	const pendingAccess = markRaw({
		node: usePendingTypeAccess(() => state.typeAccess.node?.version),
		credential: usePendingTypeAccess(() => state.typeAccess.credential?.version),
	});

	// The usage of one project. Another project gets new holders, so a late answer for the last
	// project lands in a holder that nothing reads any more.
	const makeUsage = (id: string) => ({
		node: useTypeUsage(
			async () => await fetchProjectTypeUsage(rootStore.restApiContext, 'node', id),
		),
		credential: useTypeUsage(
			async () => await fetchProjectTypeUsage(rootStore.restApiContext, 'credential', id),
		),
	});
	const usage = shallowRef<ReturnType<typeof makeUsage> | null>(null);

	/** Reads the usage counts of the open project for one kind. */
	async function loadUsage(kind: RestrictedTypeKind): Promise<void> {
		await usage.value?.[kind].load();
	}

	async function loadMissingUsage(kinds: readonly RestrictedTypeKind[]): Promise<void> {
		if (usage.value) await loadMissing(usage.value, kinds);
	}

	/** `null` until the counts load, or when they do not load. */
	const usageOf = (kind: RestrictedTypeKind, typeName: string) =>
		usage.value?.[kind].usageOf(typeName) ?? null;

	/** Shows the policy of this project. Another project drops what the page held of the last one. */
	function open(id: string): void {
		if (projectId.value === id) return;
		projectId.value = id;
		usage.value = makeUsage(id);
		pendingAccess.node.clear();
		pendingAccess.credential.clear();
		state.reset();
	}

	// With no rule in either kind, the project follows the instance. It stays off until both kinds are
	// read, and a save returns its rules, so it goes with the first restriction.
	const followsInstance = computed(() =>
		POLICY_KINDS.every((kind) => state.policies[kind]?.rules.length === 0),
	);

	/**
	 * The ids of the project `allow` rules that cannot apply because the instance restricts what they
	 * allow, one entry per rule: rules of two attached documents can share an id.
	 */
	const blockedAllowRuleIds = computed(() => {
		const idsOf = (kind: RestrictedTypeKind) =>
			(state.policies[kind]?.warnings ?? []).flatMap((warning) =>
				warning.kind === 'blockedByInstance' ? [warning.ruleId] : [],
			);
		return { node: idsOf('node'), credential: idsOf('credential') };
	});

	return {
		policies: state.policies,
		loadStates: state.loadStates,
		notEditable: state.notEditable,
		typeAccess: state.typeAccess,
		accessLoading: state.accessLoading,
		load: state.load,
		loadAccess: state.loadAccess,
		setAccess: state.setAccess,
		loadUsage,
		loadMissingUsage,
		usageOf,
		pendingAccess,
		open,
		followsInstance,
		blockedAllowRuleIds,
	};
});
