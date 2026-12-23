import {
	computed,
	onScopeDispose,
	ref,
	shallowReactive,
	toValue,
	watch,
	type MaybeRefOrGetter,
} from 'vue';

import { GENERIC_AUTH_CREDENTIAL_TYPES, type InstanceAiSetupItem } from '@n8n/api-types';
import { getResourcePermissions } from '@n8n/permissions';
import { findPlaceholderDetails } from '@n8n/utils/placeholder';
import type { INodeCredentialsDetails } from 'n8n-workflow';
import type { INodeUi, IWorkflowDb } from '@/Interface';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import {
	listenForCredentialChanges,
	useCredentialsStore,
	type CredentialFetchScope,
} from '@/features/credentials/credentials.store';
import { useCredentialOAuth } from '@/features/credentials/composables/useCredentialOAuth';
import { hasOAuthTokenData } from '@/features/credentials/composables/oauthCallback';
import type {
	ICredentialsResponse,
	IUsedCredential,
} from '@/features/credentials/credentials.types';
import {
	createWorkflowDocumentId,
	deriveHomeProject,
	useExistingWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import {
	getNodeCredentialTypes,
	getNodeParametersIssues,
} from '@/features/setupPanel/setupPanel.utils';

type OAuthConnectionStatus = 'loading' | 'connected' | 'disconnected' | 'unknown' | 'error';

// The Assistant offers only the credentials of this scope. Rows read it from the
// store's per-scope cache, so a fetch of another scope (the canvas, a chat card)
// does not change them.
const usableCredentialsScope = (workflowId: string): CredentialFetchScope => ({
	workflowId,
	forAssistant: true,
});

/**
 * A legacy credential name must be replaced with a stored credential reference.
 */
function isBoundCredential(assigned: INodeCredentialsDetails | string | undefined): boolean {
	return (
		typeof assigned !== 'string' && (Boolean(assigned?.id) || assigned?.__aiGatewayManaged === true)
	);
}

/**
 * Derives service-keyed setup items (`InstanceAiSetupItem`) for a workflow.
 * Unlike `useWorkflowSetupState` (the canvas setup wizard), it takes an
 * explicit workflowId instead of the editor's injected document store, holds
 * no UI state, and derives done-ness on demand so out-of-band changes — e.g.
 * a credential created from the credentials page — reflect immediately.
 *
 * Node state comes from the live document store while a canvas host has one
 * hydrated, and from the saved workflow (fetched here) otherwise, so the
 * derivation also works on a refreshed thread with no canvas mounted. Pass
 * `paused` while the agent is editing to defer workflow reads. Credential
 * reads continue so connections can start during the build.
 */
export function useWorkflowSetupItems(
	workflowId: MaybeRefOrGetter<string | undefined>,
	options: { paused?: MaybeRefOrGetter<boolean> } = {},
) {
	const nodeTypesStore = useNodeTypesStore();
	const credentialsStore = useCredentialsStore();
	const oauth = useCredentialOAuth();
	const oauthConnections = shallowReactive(
		new Map<string, { key: string; status: OAuthConnectionStatus }>(),
	);
	const checkedCredentialIds = shallowReactive(new Set<string>());
	watch(
		() => toValue(workflowId),
		() => checkedCredentialIds.clear(),
	);
	const workflowsListStore = useWorkflowsListStore();
	const workflowsStore = useWorkflowsStore();
	const credentialsLoadedForWorkflow = ref<string>();
	const usableCredentialsForWorkflow = computed(() => {
		const id = toValue(workflowId);
		return id
			? credentialsStore.getUsableCredentialsForScope(usableCredentialsScope(id))
			: undefined;
	});
	const credentialsAvailable = computed(() => {
		const id = toValue(workflowId);
		return (
			id !== undefined &&
			credentialsLoadedForWorkflow.value === id &&
			usableCredentialsForWorkflow.value !== undefined
		);
	});

	/** The credentials of a type that the Assistant can use in this workflow, by name. */
	function getUsableCredentialsByType(credentialType: string): ICredentialsResponse[] {
		return Object.values(usableCredentialsForWorkflow.value ?? {})
			.filter((credential) => credential.type === credentialType)
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	/** A credential that the Assistant can use in this workflow. */
	function getUsableCredential(credentialId: string): ICredentialsResponse | undefined {
		return usableCredentialsForWorkflow.value?.[credentialId];
	}

	/**
	 * The canvas host's live document store, if any. Resolved fresh so a host
	 * dispose+recreate cycle reactively swaps this to the live instance instead
	 * of pinning a disposed one. Never instantiates the (heavyweight) store.
	 */
	const documentStore = computed(() => {
		const id = toValue(workflowId);
		return id ? useExistingWorkflowDocumentStore(createWorkflowDocumentId(id)) : undefined;
	});

	/**
	 * The saved workflow as fetched by this composable. Deliberately not read
	 * back from `workflowsById`: list pages seed that cache with `nodes: []`
	 * placeholders, which would read as an empty (but "available") workflow.
	 */
	const fetchedWorkflow = ref<IWorkflowDb>();
	/**
	 * The stored credentials that the workflow uses, also those the user cannot see. A deleted
	 * credential is not in the list. A save does not return the list, so only a read sets it.
	 */
	const usedCredentials = ref<IUsedCredential[]>([]);
	const isRefreshingWorkflow = ref(false);
	let workflowFetchVersion = 0;
	onScopeDispose(() => {
		workflowFetchVersion++;
		oauthConnections.clear();
	});

	async function refreshWorkflow({ force = false } = {}) {
		const id = toValue(workflowId);
		if (!id || (!force && (toValue(options.paused) || documentStore.value?.hydrated))) return;
		const requestVersion = ++workflowFetchVersion;
		const isCurrentRequest = () =>
			requestVersion === workflowFetchVersion &&
			toValue(workflowId) === id &&
			(force || (!toValue(options.paused) && !documentStore.value?.hydrated));
		if (!isCurrentRequest()) return;
		isRefreshingWorkflow.value = true;
		// Retry the current read once. An older response can contain pre-build values.
		try {
			for (let attempt = 0; attempt < 2 && isCurrentRequest(); attempt++) {
				try {
					const workflow = await workflowsListStore.fetchWorkflow(id);
					if (isCurrentRequest()) {
						fetchedWorkflow.value = workflow;
						usedCredentials.value = workflow.usedCredentials ?? [];
					}
					return;
				} catch {
					// Keep the current rows if both attempts fail.
				}
			}
		} finally {
			if (requestVersion === workflowFetchVersion) isRefreshingWorkflow.value = false;
		}
	}

	const workflowProjectId = computed(() => {
		if (documentStore.value?.hydrated) return documentStore.value.homeProject?.id;
		const workflow = fetchedWorkflow.value;
		return workflow?.id === toValue(workflowId) && workflow
			? deriveHomeProject(workflow)?.id
			: undefined;
	});

	// Reload inputs when an edit settles or a canvas document goes away.
	// Credential and node-type reads also run during builds. Failures
	// stay silent by design — rows fall back to the thread's event feed until
	// a later pass succeeds.
	watch(
		() =>
			[
				toValue(workflowId),
				toValue(options.paused) === true,
				documentStore.value?.hydrated === true,
			] as const,
		([id, paused, hydrated]) => {
			if (!id) return;
			void nodeTypesStore.loadNodeTypesIfNotLoaded().catch(() => {});
			refreshUsableSlice();
			if (!paused && !hydrated) void refreshWorkflow();
		},
		{ immediate: true },
	);

	// The usable slice is only written by its fetch, so a credential created,
	// edited, or deleted elsewhere in the app (credential modal, credentials
	// page) would otherwise leave done-ness stale while this stays mounted.
	// Refetch this workflow's scope, not the store's last one: the slice is
	// last-writer-wins and another view may have re-anchored it elsewhere.
	function refreshUsableSlice() {
		void refreshCredentials().catch(() => {});
	}

	/** Rejects when the list cannot load, for a host that shows the error. */
	async function refreshCredentials() {
		const id = toValue(workflowId);
		if (!id) return;
		await credentialsStore.fetchUsableCredentials(usableCredentialsScope(id));
		if (toValue(workflowId) === id) credentialsLoadedForWorkflow.value = id;
	}
	listenForCredentialChanges({
		store: credentialsStore,
		onCredentialCreated: refreshUsableSlice,
		onCredentialUpdated: refreshUsableSlice,
		onCredentialDeleted: refreshUsableSlice,
	});
	workflowsStore.$onAction(({ name, args, after }) => {
		if (name !== 'updateWorkflow' || args[0] !== toValue(workflowId)) return;
		after((saved) => {
			if (saved.id !== toValue(workflowId)) return;
			// Keep the saved values visible when the write queue clears.
			workflowFetchVersion++;
			fetchedWorkflow.value = saved;
			isRefreshingWorkflow.value = false;
		});
	});

	/** Live canvas nodes when a host hydrated a document store, else the fetched save's. */
	const workflowNodes = computed<INodeUi[] | undefined>(() => {
		const docStore = documentStore.value;
		const id = toValue(workflowId);
		// Setup announcements follow a save, before the canvas receives the build result.
		if (toValue(options.paused) && fetchedWorkflow.value?.id === id)
			return fetchedWorkflow.value?.nodes;
		if (docStore?.hydrated) return docStore.allNodes;
		return id && fetchedWorkflow.value?.id === id ? fetchedWorkflow.value.nodes : undefined;
	});

	const boundCredentialIds = computed(
		() =>
			new Set(
				(workflowNodes.value ?? []).flatMap((node) =>
					Object.values(node.credentials ?? {}).map((credential) => credential.id),
				),
			),
	);
	// Workflow bindings take over tracking once an early selection is saved.
	watch(boundCredentialIds, (ids) => {
		for (const id of checkedCredentialIds) {
			if (ids.has(id)) checkedCredentialIds.delete(id);
		}
	});
	const boundOAuthCredentials = computed(() => {
		const ids = new Set([...boundCredentialIds.value, ...checkedCredentialIds]);
		return [...ids].flatMap((id) => {
			const credential = getBoundCredential(id);
			return credential && !credential.isResolvable && oauth.isOAuthCredentialType(credential.type)
				? [
						{
							id: credential.id,
							key: JSON.stringify([
								toValue(workflowId),
								credential.type,
								credential.updatedAt,
								[...(credential.scopes ?? [])].sort(),
							]),
						},
					]
				: [];
		});
	});
	const isCheckingOAuthCredentials = computed(() =>
		boundOAuthCredentials.value.some(({ id, key }) => {
			const connection = oauthConnections.get(id);
			return connection?.key !== key || connection.status === 'loading';
		}),
	);
	watch(
		boundOAuthCredentials,
		async (credentials) => {
			const ids = new Set(credentials.map(({ id }) => id));
			for (const id of oauthConnections.keys()) {
				if (!ids.has(id)) oauthConnections.delete(id);
			}
			await Promise.all(
				credentials.map(async ({ id, key }) => {
					const cached = oauthConnections.get(id);
					// Equivalent workflow/store updates must preserve results and in-flight reads.
					if (cached?.key === key && cached.status !== 'error') return;
					const connection = { key, status: 'loading' as const };
					oauthConnections.set(id, connection);
					const permissions = getResourcePermissions(getBoundCredential(id)?.scopes).credential;
					let status: OAuthConnectionStatus =
						permissions.read && !permissions.update ? 'unknown' : 'error';
					try {
						const loaded = await credentialsStore.getCredentialData({ id });
						const data = loaded?.data;
						if (data && typeof data === 'object') {
							// Other grants obtain tokens without a user sign-in.
							status =
								Boolean(
									data.grantType && !['authorizationCode', 'pkce'].includes(String(data.grantType)),
								) || hasOAuthTokenData(loaded)
									? 'connected'
									: 'disconnected';
						}
					} catch {
						// Read-only credentials can remain usable without access to their data.
					}
					// A removed or changed credential must not accept an older response.
					if (oauthConnections.get(id) === connection) oauthConnections.set(id, { key, status });
				}),
			);
		},
		{ immediate: true },
	);

	/**
	 * Node state is available from a hydrated canvas store or the fetched
	 * workflow. Node types must be in too: deriving without them drops
	 * type-defined credentials and reads parameters as issue-free, so items
	 * would falsely show as done.
	 */
	const isWorkflowAvailable = computed(
		() => nodeTypesStore.allNodeTypes.length > 0 && workflowNodes.value !== undefined,
	);

	const nodesByName = computed(() => {
		const byName = new Map<string, INodeUi>();
		for (const node of workflowNodes.value ?? []) byName.set(node.name, node);
		return byName;
	});

	function getPendingParameterNames(node: INodeUi): Set<string> {
		const names = new Set(Object.keys(getNodeParametersIssues(nodeTypesStore, node)));
		// Non-empty placeholder values pass normal required-field validation.
		for (const [name, value] of Object.entries(node.parameters)) {
			if (findPlaceholderDetails(value).length > 0) names.add(name);
		}
		return names;
	}

	const nodesRequiringSetup = computed(() => {
		return (workflowNodes.value ?? [])
			.filter((node) => !node.disabled)
			.map((node) => ({
				node,
				credentialTypes: getNodeCredentialTypes(nodeTypesStore, node),
				parameterNames: getPendingParameterNames(node),
			}))
			.filter(
				({ credentialTypes, parameterNames }) =>
					credentialTypes.length > 0 || parameterNames.size > 0,
			);
	});

	/**
	 * Parameter rows this composable has seen raise issues, kept so resolving
	 * them renders a checked row instead of dropping it (credential rows get
	 * this for free — they derive from workflow structure, not issue state).
	 * Session-scoped memory, cleared when the target workflow changes.
	 */
	const settledParameterItems = new Map<
		string,
		Extract<InstanceAiSetupItem, { kind: 'parameters' }>
	>();
	watch(
		() => toValue(workflowId),
		() => settledParameterItems.clear(),
	);

	/**
	 * Items keyed like the agent's durable `setup-items` events
	 * (`${workflowId}:${kind}:${key}`), so event rows and derived rows
	 * reconcile to the same identity. Credential items are per credential
	 * type, fanned out to the nodes using it via `nodeBindings` — except
	 * generic auth types, where one credential of the type serves many
	 * services so nodes can't share a row (or a done state): those are one
	 * item per node, with the node name in the id.
	 */
	const derivedCredentialItems = computed<InstanceAiSetupItem[]>(() => {
		const id = toValue(workflowId);
		if (!id || !isWorkflowAvailable.value) return [];

		const items: InstanceAiSetupItem[] = [];

		const bindingsByCredentialType = new Map<string, Array<{ nodeName: string }>>();
		for (const { node, credentialTypes } of nodesRequiringSetup.value) {
			for (const credentialType of credentialTypes) {
				const bindings = bindingsByCredentialType.get(credentialType) ?? [];
				bindings.push({ nodeName: node.name });
				bindingsByCredentialType.set(credentialType, bindings);
			}
		}
		for (const [credentialType, nodeBindings] of bindingsByCredentialType) {
			const appDisplayName = credentialsStore.getCredentialTypeByName(credentialType)?.displayName;
			if (GENERIC_AUTH_CREDENTIAL_TYPES.has(credentialType)) {
				for (const binding of nodeBindings) {
					items.push({
						id: `${id}:credential:${credentialType}:${binding.nodeName}`,
						kind: 'credential',
						credentialType,
						appDisplayName,
						nodeBindings: [binding],
					});
				}
				continue;
			}
			items.push({
				id: `${id}:credential:${credentialType}`,
				kind: 'credential',
				credentialType,
				appDisplayName,
				nodeBindings,
			});
		}

		return items;
	});

	const derivedItems = computed<InstanceAiSetupItem[]>(() => {
		const id = toValue(workflowId);
		if (!id || !isWorkflowAvailable.value) return [];
		const items = [...derivedCredentialItems.value];

		for (const { node, parameterNames: pendingNames } of nodesRequiringSetup.value) {
			const parameterNames = [...pendingNames];
			if (parameterNames.length === 0) continue;
			const item = {
				id: `${id}:parameters:${node.name}`,
				kind: 'parameters' as const,
				nodeName: node.name,
				parameterNames,
			};
			// Remembering inside the computed is safe: the write is idempotent
			// and the map is only ever read further down in the same pass.
			settledParameterItems.set(item.id, item);
			items.push(item);
		}
		// Re-list once-required parameter rows whose issues resolved (they now
		// render as done). Rows whose node is gone or disabled no longer apply.
		// The map only holds the current workflow's rows: it is cleared on id change.
		for (const item of settledParameterItems.values()) {
			if (items.some((existing) => existing.id === item.id)) continue;
			const node = nodesByName.value.get(item.nodeName);
			if (!node || node.disabled) continue;
			items.push(item);
		}

		return items;
	});

	function getBoundCredential(credentialId: string | null | undefined) {
		return credentialId
			? (usableCredentialsForWorkflow.value?.[credentialId] ??
					credentialsStore.getCredentialById(credentialId))
			: undefined;
	}

	function isCredentialConfigured(assigned: INodeCredentialsDetails | string | undefined): boolean {
		if (!isBoundCredential(assigned)) return false;
		const credentialId = typeof assigned !== 'string' ? assigned?.id : undefined;
		const usable = usableCredentialsForWorkflow.value;
		// The Assistant cannot use a bound credential that its scope does not list.
		if (credentialId && usable && !usable[credentialId]) return false;
		const credential = getBoundCredential(credentialId);
		if (credential && !credential.isResolvable && oauth.isOAuthCredentialType(credential.type)) {
			if (!boundCredentialIds.value.has(credential.id)) checkedCredentialIds.add(credential.id);
			// Wait for the redacted token flag. Missing data remains unknown for shared credentials.
			const status = oauthConnections.get(credential.id)?.status;
			return status === 'connected' || status === 'unknown';
		}
		return !credential?.isResolvable || credential.connectedByMe !== false;
	}

	/** Completion requires a binding on every node, not merely an available account. */
	function isItemDone(
		item: InstanceAiSetupItem,
		readNode: (name: string) => INodeUi | undefined = getNodeByName,
	): boolean {
		if (item.kind === 'credential') {
			const nodeNames = (item.nodeBindings ?? []).map((binding) => binding.nodeName);
			return (
				nodeNames.length > 0 &&
				nodeNames.every((nodeName) =>
					isCredentialConfigured(readNode(nodeName)?.credentials?.[item.credentialType]),
				)
			);
		}

		const node = readNode(item.nodeName);
		if (!node) return false;
		const pendingNames = getPendingParameterNames(node);
		return item.parameterNames.every((parameterName) => {
			const root = parameterName.split(/[.[\]]/)[0] ?? parameterName;
			return !pendingNames.has(root);
		});
	}

	/** The workflow node behind an item, for detail views that host node inputs. */
	function getNodeByName(nodeName: string): INodeUi | undefined {
		return nodesByName.value.get(nodeName);
	}

	return {
		credentialsAvailable,
		workflowNodes,
		usedCredentials,
		savedWorkflowChecksum: computed(() => fetchedWorkflow.value?.checksum),
		isCheckingOAuthCredentials,
		isWorkflowAvailable,
		hasWorkflowNodes: computed(() => (workflowNodes.value?.length ?? 0) > 0),
		workflowProjectId,
		derivedItems,
		derivedCredentialItems,
		isItemDone,
		isCredentialConfigured,
		getUsableCredentialsByType,
		getUsableCredential,
		isRefreshingWorkflow,
		getNodeByName,
		refreshWorkflow,
		refreshCredentials,
	};
}
