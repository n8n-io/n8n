import type {
	CredentialTypeAvailability,
	N8nEnvFeatFlags,
	NodeTypeAvailability,
	SubWorkflowPolicyCheckResponse,
} from '@n8n/api-types';
import { getProject, ResponseError, type Project } from '@n8n/rest-api-client';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { computed, reactive, ref, shallowRef } from 'vue';

import {
	fetchAvailableCredentialTypes,
	fetchAvailableTypes,
	fetchSubWorkflowPolicyCheck,
	fetchWorkflowAvailableCredentialTypes,
	fetchWorkflowAvailableTypes,
} from './type-availability-policies.api';
import {
	TYPE_AVAILABILITY_POLICIES_MODULE_ID,
	TYPE_AVAILABILITY_POLICIES_STORE_ID,
} from './type-availability-policies.constants';

const isRefusal = (error: unknown) =>
	error instanceof ResponseError && (error.httpStatusCode === 404 || error.httpStatusCode === 403);

const subWorkflowCheckKey = (parentWorkflowId: string, subWorkflowId: string) =>
	`${parentWorkflowId}:${subWorkflowId}`;

/** The project to read, and the workflow to read it through when the user may lack a role in it. */
export type AvailabilitySource = { projectId: string; workflowId?: string };

/**
 * Both routes give the same answer for one project, so a request without a workflow is covered by
 * one through a workflow of that project. Not the reverse: the project routes may be refused.
 */
const covers = (current: AvailabilitySource, wanted: AvailabilitySource) =>
	current.projectId === wanted.projectId &&
	(wanted.workflowId === undefined || current.workflowId === wanted.workflowId);

function unavailableByName<T extends { name: string; available: boolean }>(
	entries: T[],
): ReadonlyMap<string, T> {
	return new Map(entries.filter((entry) => !entry.available).map((entry) => [entry.name, entry]));
}

export const useTypeAvailabilityPoliciesStore = defineStore(
	TYPE_AVAILABILITY_POLICIES_STORE_ID,
	() => {
		const rootStore = useRootStore();
		const settingsStore = useSettingsStore();

		const restrictedNodeTypes = shallowRef<ReadonlyMap<string, NodeTypeAvailability>>(new Map());
		const restrictedCredentialTypes = shallowRef<ReadonlyMap<string, CredentialTypeAvailability>>(
			new Map(),
		);
		const loadedProjectId = ref<string | null>(null);
		const policyProject = shallowRef<Project | null>(null);
		const requestedSource = shallowRef<AvailabilitySource | null>(null);
		const requestedProjectId = computed(() => requestedSource.value?.projectId ?? null);
		const isLoading = ref(false);
		let latestRequest = 0;
		let pendingLoad: Promise<void> | null = null;
		let pendingSource: AvailabilitySource | null = null;

		/**
		 * Keyed by parent and sub-workflow, because the answer depends on whether the parent may
		 * call the sub-workflow. `null` means the call is refused, so there is nothing to show.
		 */
		const subWorkflowChecks = reactive(new Map<string, SubWorkflowPolicyCheckResponse | null>());
		/** Checks that failed to load. They stay out of the cache, so the next fetch retries. */
		const failedSubWorkflowChecks = reactive(new Set<string>());
		const subWorkflowRequests = new Map<string, Promise<void>>();
		let subWorkflowGeneration = 0;

		const isEnabled = computed(
			() => settingsStore.isModuleActive(TYPE_AVAILABILITY_POLICIES_MODULE_ID) ?? false,
		);

		/**
		 * Hides only the project policy pages. Project policies that exist still apply. Reads the flag
		 * as `useEnvFeatureFlag` does, which a module cannot import from the editor.
		 */
		const isProjectPoliciesEnabled = computed(() => {
			const flag =
				settingsStore.settings.envFeatureFlags?.N8N_ENV_FEAT_PROJECT_POLICIES ??
				(import.meta.env as N8nEnvFeatFlags).N8N_ENV_FEAT_PROJECT_POLICIES;
			return isEnabled.value && flag !== 'false' && !!flag;
		});

		async function fetchForProject(
			projectId: string,
			{ workflowId }: { workflowId?: string } = {},
		): Promise<void> {
			await fetchForSource(workflowId === undefined ? { projectId } : { projectId, workflowId });
		}

		async function fetchForSource(source: AvailabilitySource): Promise<void> {
			if (!isEnabled.value) return;
			if (pendingLoad && pendingSource && covers(pendingSource, source)) return await pendingLoad;

			// A requested workflow that still covers the request is kept, so a later load or a retry
			// after a failure reads through it again.
			const current = requestedSource.value;
			const target = current && covers(current, source) ? current : source;
			requestedSource.value = target;
			latestRequest++;

			// Both routes give the same answer for one project, so a loaded answer is kept.
			if (target.projectId === loadedProjectId.value) {
				isLoading.value = false;
				pendingLoad = null;
				return;
			}

			await load(target);
		}

		/** Refetches the current project after the server's node set changed. */
		async function reload(): Promise<void> {
			if (!isEnabled.value || requestedSource.value === null) return;

			await load(requestedSource.value);
		}

		/**
		 * Loads both kinds together. A credential-only node's answer composes the two, so they
		 * must describe the same project at the same time: either both maps are the project's or
		 * neither is.
		 */
		async function load(source: AvailabilitySource): Promise<void> {
			const promise = runLoad(source).finally(() => {
				if (pendingLoad === promise) pendingLoad = null;
			});
			pendingLoad = promise;
			pendingSource = source;
			await promise;
		}

		async function runLoad({ projectId, workflowId }: AvailabilitySource): Promise<void> {
			const request = ++latestRequest;
			const context = rootStore.restApiContext;
			isLoading.value = true;
			try {
				const [nodeTypes, credentialTypes, project] = await Promise.all([
					workflowId
						? fetchWorkflowAvailableTypes(context, workflowId)
						: fetchAvailableTypes(context, projectId),
					workflowId
						? fetchWorkflowAvailableCredentialTypes(context, workflowId)
						: fetchAvailableCredentialTypes(context, projectId),
					// Refused for a user without a role in the project, so the editor never names it.
					getProject(context, projectId).catch(() => null),
				]);
				if (request !== latestRequest) return;

				restrictedNodeTypes.value = unavailableByName(nodeTypes);
				restrictedCredentialTypes.value = unavailableByName(credentialTypes);
				policyProject.value = project;
				loadedProjectId.value = projectId;
			} catch (error) {
				if (request !== latestRequest) return;

				console.error('Failed to fetch available types for project', projectId, error);
				restrictedNodeTypes.value = new Map();
				restrictedCredentialTypes.value = new Map();
				policyProject.value = null;
				loadedProjectId.value = null;
			} finally {
				if (request === latestRequest) isLoading.value = false;
			}
		}

		function getNodeTypeAvailability(name: string): NodeTypeAvailability {
			if (loadedProjectId.value !== requestedProjectId.value) return { name, available: true };

			return restrictedNodeTypes.value.get(name) ?? { name, available: true };
		}

		function isNodeTypeAvailable(name: string): boolean {
			return getNodeTypeAvailability(name).available;
		}

		function getCredentialTypeAvailability(name: string): CredentialTypeAvailability {
			if (loadedProjectId.value !== requestedProjectId.value) return { name, available: true };

			return restrictedCredentialTypes.value.get(name) ?? { name, available: true };
		}

		/**
		 * Loads the policy check for one sub-workflow call. Callers that render the same call share
		 * one request. `force` refetches a loaded answer, for a surface that must be current.
		 */
		async function fetchSubWorkflowCheck(
			parentWorkflowId: string,
			subWorkflowId: string,
			{ force = false }: { force?: boolean } = {},
		): Promise<void> {
			if (!isEnabled.value) return;

			const key = subWorkflowCheckKey(parentWorkflowId, subWorkflowId);
			const pending = subWorkflowRequests.get(key);
			if (pending) return await pending;
			if (!force && subWorkflowChecks.has(key)) return;

			const generation = subWorkflowGeneration;
			const request = fetchSubWorkflowPolicyCheck(
				rootStore.restApiContext,
				parentWorkflowId,
				subWorkflowId,
			)
				.then(
					(check) => ({ loaded: true as const, check }),
					(error: unknown) =>
						// The endpoint answers 404 for a call the caller policy refuses, and 403 when
						// the user may not check the parent. Neither changes until the page reloads.
						isRefusal(error) ? { loaded: true as const, check: null } : { loaded: false as const },
				)
				.then((result) => {
					if (generation !== subWorkflowGeneration) return;

					subWorkflowRequests.delete(key);
					if (result.loaded) {
						subWorkflowChecks.set(key, result.check);
						failedSubWorkflowChecks.delete(key);
					} else {
						subWorkflowChecks.delete(key);
						failedSubWorkflowChecks.add(key);
					}
				});
			subWorkflowRequests.set(key, request);

			await request;
		}

		function getSubWorkflowCheck(
			parentWorkflowId: string,
			subWorkflowId: string,
		): SubWorkflowPolicyCheckResponse | null {
			return subWorkflowChecks.get(subWorkflowCheckKey(parentWorkflowId, subWorkflowId)) ?? null;
		}

		/** The check failed to load, so the editor cannot tell whether a call would be refused. */
		function hasSubWorkflowCheckFailed(parentWorkflowId: string, subWorkflowId: string): boolean {
			return failedSubWorkflowChecks.has(subWorkflowCheckKey(parentWorkflowId, subWorkflowId));
		}

		function reset(): void {
			latestRequest++;
			subWorkflowGeneration++;
			subWorkflowChecks.clear();
			failedSubWorkflowChecks.clear();
			subWorkflowRequests.clear();
			restrictedNodeTypes.value = new Map();
			restrictedCredentialTypes.value = new Map();
			policyProject.value = null;
			loadedProjectId.value = null;
			requestedSource.value = null;
			pendingLoad = null;
			pendingSource = null;
			isLoading.value = false;
		}

		return {
			isEnabled,
			isProjectPoliciesEnabled,
			isLoading,
			loadedProjectId,
			requestedProjectId,
			requestedSource,
			policyProject,
			fetchForProject,
			fetchForSource,
			reload,
			getNodeTypeAvailability,
			isNodeTypeAvailable,
			getCredentialTypeAvailability,
			fetchSubWorkflowCheck,
			getSubWorkflowCheck,
			hasSubWorkflowCheckFailed,
			reset,
		};
	},
);
