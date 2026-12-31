/**
 * Credential Resolution
 *
 * Shared helper that resolves undefined/null credentials in WorkflowJSON.
 * Unresolvable credentials are removed ("mocked") and reported via the mock
 * metadata fields; the node simulation plan (classify-node-destructiveness)
 * picks mocked nodes up and pins them with generated fixtures at verify time.
 */

import {
	AI_GATEWAY_MANAGED_TAG,
	TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE,
	shouldAutoResolveCredential,
} from '@n8n/api-types';
import type { NodeJSON, WorkflowJSON } from '@n8n/workflow-sdk';

import { createUnreachableChatModelCheck } from './chat-model-credential-reach';
import {
	AI_GATEWAY_CREDENTIAL,
	GENERIC_AUTH_CREDENTIAL_TYPES,
	N8N_CONNECT_DISPLAY_NAME,
	isAiGatewayManagedCredential,
} from './credential-utils';
import type { ResolvedCredential } from './resolved-credential.schema';
import {
	getCredentialActivationParameters,
	getCredentialActivationState,
	getValidCredentialTypes,
	resolveSupportedSiblingCredentialType,
} from './setup-workflow.service';
import type { InstanceAiContext } from '../../types';

export type { ResolvedCredential };

/** Flat credential entry — preserves duplicates of the same type. */
export interface CredentialEntry {
	id: string;
	name: string;
	type: string;
}

/**
 * Credential map passed from the orchestrator.
 * Keyed by credential type (e.g., "openAiApi", "gmailOAuth2", "slackApi").
 */
export type CredentialMap = Map<string, CredentialEntry[]>;

/**
 * Names that the builder wrote in `newCredential('name')` calls without an id,
 * keyed by node name and then credential type. The SDK serializes these calls
 * to `undefined`, so the build step collects the names on a separate channel.
 */
export type RequestedCredentialNames = Record<string, Record<string, string>>;

/** A stored credential that a node of the workflow already uses. */
interface SiblingBinding {
	id: string;
	name: string;
	/** The name that the builder wrote for the slot that this binding filled. */
	requestedName?: string;
}

/**
 * Build a credential map from all available credentials.
 * Non-fatal — returns an empty map if listing fails.
 */
export async function buildCredentialMap(
	credentialService: Pick<InstanceAiContext['credentialService'], 'list'>,
): Promise<CredentialMap> {
	const map: CredentialMap = new Map();
	try {
		const allCreds = await credentialService.list();
		for (const cred of allCreds) {
			const entries = map.get(cred.type) ?? [];
			entries.push({ id: cred.id, name: cred.name, type: cred.type });
			map.set(cred.type, entries);
		}
	} catch {
		// Non-fatal — credentials will be unresolved
	}
	return map;
}

/** Result of credential resolution — mock metadata for the simulation plan. */
export interface CredentialResolutionResult {
	/** Node names whose credentials were mocked. */
	mockedNodeNames: string[];
	/** Credential types that were mocked (deduplicated). */
	mockedCredentialTypes: string[];
	/** Map of node name → credential types that were mocked on that node. */
	mockedCredentialsByNode: Record<string, string[]>;
	/**
	 * Credential types from `preferNewCredentialTypes` the resolver actually left
	 * open for the user to create. Not derivable from `mockedCredentialTypes`: a
	 * slot the source omitted entirely is held by the required-type pass, which
	 * attaches nothing and therefore mocks nothing.
	 */
	heldForNewCredentialTypes: string[];
	/**
	 * Map of node name → credentials the resolver attached automatically
	 * (restored from the saved workflow or auto-bound to the sole existing
	 * candidate). These nodes are already connected — the agent must not ask
	 * the user to connect or create them.
	 */
	resolvedCredentialsByNode: Record<string, ResolvedCredential[]>;
	/**
	 * Map of node name → why Gateway credits cannot run the node (for example an
	 * unsupported operation), although they cover its credential type. These
	 * slots stay open for the user's own credential.
	 */
	gatewayRejectionsByNode?: Record<string, string>;
	/**
	 * Map of node name → the auth parameters its source set before the build
	 * switched it to managed OAuth or Gateway credits. Pass it back on the next build of the same
	 * source, so a node whose auth the edit left alone is switched again.
	 */
	managedAuthSwitches?: ManagedAuthSwitches;
}

export type ManagedAuthSwitches = Record<string, Record<string, unknown>>;

/**
 * Human-readable summary of automatically attached credentials, meant to be
 * relayed on the build result so the agent knows setup is not needed for them.
 */
export function buildCredentialResolutionNote(
	resolvedCredentialsByNode: Record<string, ResolvedCredential[]>,
	heldForNewCredentialTypes: readonly string[] = [],
	options?: { n8nCreditsDepleted?: boolean; gatewayRejectionsByNode?: Record<string, string> },
): string | undefined {
	const storedParts: string[] = [];
	const gatewayParts: string[] = [];
	for (const [nodeName, resolved] of Object.entries(resolvedCredentialsByNode)) {
		for (const credential of resolved) {
			const label = `(${credential.type}) on node "${nodeName}"`;
			if (credential.id === null) gatewayParts.push(label);
			else storedParts.push(`"${credential.name}" ${label}`);
		}
	}
	const gatewayRejectedParts = Object.entries(options?.gatewayRejectionsByNode ?? {}).map(
		([nodeName, reason]) => `"${nodeName}" (${reason})`,
	);
	if (
		storedParts.length === 0 &&
		gatewayParts.length === 0 &&
		heldForNewCredentialTypes.length === 0 &&
		gatewayRejectedParts.length === 0
	) {
		return undefined;
	}

	const sentences: string[] = [];
	if (heldForNewCredentialTypes.length > 0) {
		// Restate the request the flag encodes: the next setup call has to repeat it,
		// or the card falls back to preselecting an existing credential.
		sentences.push(
			`Left unresolved because the user asked to create them fresh: ${heldForNewCredentialTypes.join(', ')}. ` +
				`Route these to credential setup and pass preferNewCredentials: ${JSON.stringify(heldForNewCredentialTypes)} ` +
				'so the card opens on credential creation instead of preselecting an existing credential.',
		);
	}
	if (storedParts.length > 0) {
		sentences.push(`Connected existing credential(s) automatically: ${storedParts.join('; ')}.`);
	}
	if (gatewayParts.length > 0) {
		sentences.push(
			`Set up automatically with Gateway credits (no API key required) for: ${gatewayParts.join('; ')}.`,
		);
	}
	if (storedParts.length > 0 || gatewayParts.length > 0) {
		// Scoped to what was actually attached — a type held back for fresh creation
		// must still be routed to setup.
		sentences.push(
			'Those attached credentials are already set up — do not ask the user to connect or create them, and do not route them to credential setup.',
		);
	}
	if (gatewayParts.length > 0) {
		sentences.push(
			options?.n8nCreditsDepleted
				? 'Gateway credits are depleted. Tell the user they must top up Gateway credits or add their own key on the node before the workflow can run. Do not offer a live test. Do not say it works out of the box.'
				: 'Briefly let the user know these run on Gateway credits and work out of the box, and that they can switch to their own key anytime by editing the credential on the node.',
		);
	}
	if (gatewayRejectedParts.length > 0) {
		sentences.push(
			`Gateway credits cannot run these nodes, so they need the user's own credential: ${gatewayRejectedParts.join('; ')}. ` +
				'Tell the user why these nodes need their own credential. ' +
				'Switch a node to an operation that Gateway credits support only if that operation does the same job, and tell the user about the switch.',
		);
	}
	return sentences.join(' ');
}

export async function isN8nCreditsWalletDepleted(
	context: Pick<InstanceAiContext, 'credentialService'>,
	resolvedCredentialsByNode: Record<string, ResolvedCredential[]>,
): Promise<boolean> {
	const hasN8nCreditsAttached = Object.values(resolvedCredentialsByNode).some((credentials) =>
		credentials.some((credential) => credential.id === null),
	);
	if (!hasN8nCreditsAttached) return false;
	const wallet = await context.credentialService.getAiGatewayWallet?.();
	return wallet !== null && wallet !== undefined && wallet.balance <= 0;
}

/**
 * Resolve undefined/null credentials in the workflow JSON.
 *
 * `newCredential()` produces `NewCredentialImpl` which serializes to `undefined`
 * in `toJSON()`. Resolution strategy (in order):
 * 1. Restore from the existing workflow (preserve the user's chosen credential on updates)
 * 2. Preserve explicit valid raw credential ids
 * 3. Mock: remove the credential key and report the node in the mock metadata
 *
 * `preferNewCredentialTypes` opts a type out of every automatic attachment: the
 * user asked for a fresh credential, so an unresolved slot of that type is
 * mocked and left for credential setup instead of being silently filled from a
 * sibling node, the saved workflow, the sole stored candidate, or n8n credits.
 *
 * `requestedCredentialNames` holds the names of unresolved `newCredential()`
 * slots. A slot that names a different account than the sibling credential of
 * its type does not reuse that credential, so setup asks for it.
 *
 * `priorManagedAuthSwitches` is the `managedAuthSwitches` of the previous build
 * of this source. A saved node moves to managed OAuth or Gateway credits only
 * when its source still sets the auth recorded there; any other auth on a saved
 * node is a choice and stays.
 *
 * Nothing is ever written into json.pinData — the saved workflow stays clean.
 */
export async function resolveCredentials(
	json: WorkflowJSON,
	workflowId: string | undefined,
	ctx: InstanceAiContext,
	availableCredentials?: CredentialMap,
	preferNewCredentialTypes?: readonly string[],
	setupSelections?: Record<string, ResolvedCredential[]>,
	requestedCredentialNames?: RequestedCredentialNames,
	priorManagedAuthSwitches?: ManagedAuthSwitches,
): Promise<CredentialResolutionResult> {
	const preferNewTypes = new Set(preferNewCredentialTypes ?? []);
	const heldForNewCredentialTypes = new Set<string>();
	const mockedNodeNames: string[] = [];
	const mockedCredentialTypesSet = new Set<string>();
	const mockedCredentialsByNode: Record<string, string[]> = {};
	const resolvedCredentialsByNode: Record<string, ResolvedCredential[]> = {};
	const gatewayRejectionsByNode: Record<string, string> = {};

	// n8n credits support is process-global config; memoize per type for this call.
	const gatewaySupportCache = new Map<string, boolean>();
	const isGatewayCredentialType = async (credType: string): Promise<boolean> => {
		if (!ctx.credentialService.isAiGatewayCredentialType) return false;
		const cached = gatewaySupportCache.get(credType);
		if (cached !== undefined) return cached;
		const supported = await ctx.credentialService
			.isAiGatewayCredentialType(credType)
			.catch(() => false);
		gatewaySupportCache.set(credType, supported);
		return supported;
	};

	// A covered credential type is not enough: the gateway also checks the node
	// (action, version, hidden properties) when the workflow runs.
	const getGatewayRejection = async (node: NodeJSON, credType: string) =>
		await ctx.credentialService.getAiGatewayNodeRejection?.(node, credType);
	const canUseGatewayCredits = async (node: NodeJSON, credType: string) =>
		(await isGatewayCredentialType(credType)) && !(await getGatewayRejection(node, credType));

	const hasStoredCredential = (credType: string): boolean =>
		(availableCredentials?.get(credType)?.length ?? 0) > 0;

	// Fallback for a gateway-unsupported slot: a supported sibling credential type
	// the node can be switched to. See resolveSupportedSiblingCredentialType.
	const resolveSupportedSiblingType = async (
		node: NodeJSON,
		unsupportedType: string,
	): Promise<string | undefined> =>
		await resolveSupportedSiblingCredentialType(
			ctx,
			node,
			unsupportedType,
			async (credType) => await canUseGatewayCredits(node, credType),
			hasStoredCredential,
		);

	// Managed OAuth (instance-provided OAuth client) is instance-global config;
	// memoize per type for this call.
	const managedOAuthCache = new Map<string, boolean>();
	const isManagedOAuthType = async (credType: string): Promise<boolean> => {
		if (!ctx.credentialService.isManagedOAuthCredentialType) return false;
		const cached = managedOAuthCache.get(credType);
		if (cached !== undefined) return cached;
		const supported = await ctx.credentialService
			.isManagedOAuthCredentialType(credType)
			.catch(() => false);
		managedOAuthCache.set(credType, supported);
		return supported;
	};

	// Fallback for a slot the user would otherwise fill by hand: a sibling
	// credential type whose OAuth client the instance provides, so setup offers
	// one-click connect instead of an API-key form (INS-973).
	const resolveManagedOAuthSiblingType = async (
		node: NodeJSON,
		currentType: string,
	): Promise<string | undefined> =>
		await resolveSupportedSiblingCredentialType(
			ctx,
			node,
			currentType,
			isManagedOAuthType,
			hasStoredCredential,
		);

	// The parameters that make the credential type the active slot (e.g.
	// `authentication`). Undefined when the slot is already active (never rewrite
	// a valid value) or no switch can reach it (version-gated).
	const getManagedAuthActivation = async (node: NodeJSON, credentialType: string) => {
		let nodeDesc: Awaited<ReturnType<typeof ctx.nodeService.getDescription>> | undefined;
		try {
			nodeDesc = await ctx.nodeService.getDescription(node.type, node.typeVersion ?? 1);
		} catch {
			return undefined;
		}
		const credential = nodeDesc?.credentials?.find((cred) => cred.name === credentialType);
		if (!credential || getCredentialActivationState(node, credential) !== 'activatable') {
			return undefined;
		}
		const activation = getCredentialActivationParameters(credential.displayOptions);
		return Object.keys(activation).length > 0 ? activation : undefined;
	};

	// Switch the node's parameters so the attached credential type is the active slot.
	const applyManagedAuth = async (node: NodeJSON, credentialType: string): Promise<void> => {
		const activation = await getManagedAuthActivation(node, credentialType);
		if (activation) node.parameters = { ...node.parameters, ...activation };
	};

	// Saved parameters by node name. Undefined when the saved workflow could not
	// load: then every node counts as saved, so no auth choice is overwritten.
	let savedParamsByNode: Map<string, Record<string, unknown>> | undefined = new Map();
	const managedAuthSwitches: ManagedAuthSwitches = {};

	// Switch the node's auth to a sibling credential type only when nobody chose
	// it: a new node, or a saved node whose source still sets the auth an earlier
	// build switched away from, while the saved node is still on the switched
	// auth. False keeps the source's auth.
	const switchAuthToSibling = async (node: NodeJSON, siblingType: string): Promise<boolean> => {
		const activation = await getManagedAuthActivation(node, siblingType);
		if (!activation) return true;
		const sourceAuth: Record<string, unknown> = {};
		for (const key of Object.keys(activation)) {
			if (node.parameters?.[key] !== undefined) sourceAuth[key] = node.parameters[key];
		}
		const saved = node.name ? savedParamsByNode?.get(node.name) : undefined;
		if (!savedParamsByNode || saved) {
			const prior = node.name ? priorManagedAuthSwitches?.[node.name] : undefined;
			const unchanged =
				prior !== undefined &&
				Object.entries(activation).every(
					([key, value]) => sourceAuth[key] === prior[key] && (!saved || saved[key] === value),
				);
			if (!unchanged) return false;
		}
		if (node.name) managedAuthSwitches[node.name] = sourceAuth;
		node.parameters = { ...node.parameters, ...activation };
		return true;
	};

	// The Gateway credits sibling the node switched to, if any.
	const switchToGatewaySibling = async (
		node: NodeJSON,
		unsupportedType: string,
	): Promise<string | undefined> => {
		const siblingType = await resolveSupportedSiblingType(node, unsupportedType);
		return siblingType && (await switchAuthToSibling(node, siblingType)) ? siblingType : undefined;
	};

	// The managed-OAuth sibling the node switched to, if any. Returns the type to mock.
	const switchToManagedOAuth = async (
		node: NodeJSON,
		currentType: string,
	): Promise<string | undefined> => {
		const siblingType = await resolveManagedOAuthSiblingType(node, currentType);
		return siblingType && (await switchAuthToSibling(node, siblingType)) ? siblingType : undefined;
	};

	// Build a map of existing credentials by node name (for updates)
	const existingCredsByNode = new Map<string, Record<string, unknown>>();
	let savedWorkflow: WorkflowJSON | undefined;
	if (workflowId) {
		try {
			savedWorkflow = await ctx.workflowService.getAsWorkflowJSON(workflowId);
			for (const existingNode of savedWorkflow.nodes ?? []) {
				if (existingNode.name) {
					savedParamsByNode.set(existingNode.name, existingNode.parameters ?? {});
				}
				if (existingNode.credentials && existingNode.name) {
					existingCredsByNode.set(existingNode.name, existingNode.credentials);
				}
			}
		} catch {
			// Can't fetch existing — will try other strategies
			savedParamsByNode = undefined;
		}
	}

	// Automatic attachments only: a credential the builder or the user chose stays.
	const findUnreachableModel = createUnreachableChatModelCheck(ctx, savedWorkflow);
	// Gateway credits serve one model list for every credential type, so a model
	// they cannot reach also rules out a sibling type.
	const getGatewayModelRejection = async (node: NodeJSON, credType: string) => {
		if (!(await isGatewayCredentialType(credType))) return undefined;
		const modelId = await findUnreachableModel(node, credType, {
			id: AI_GATEWAY_MANAGED_TAG,
			name: N8N_CONNECT_DISPLAY_NAME,
		});
		return modelId && `Gateway credits do not serve the model "${modelId}"`;
	};
	/** The node rejection of Gateway credits, else the model rejection, and whether the model caused it. */
	const getImplicitGatewayRejection = async (node: NodeJSON, credType: string) => {
		const nodeRejection = await getGatewayRejection(node, credType);
		if (nodeRejection) return { rejection: nodeRejection, byModel: false };
		const modelRejection = await getGatewayModelRejection(node, credType);
		return { rejection: modelRejection, byModel: modelRejection !== undefined };
	};

	// Stored-credential bindings per type, in node order, across the in-flight JSON
	// and the saved workflow, so per-slot sibling reuse below is a map lookup
	// instead of a rescan of every node. Bindings created during resolution
	// register themselves so they stay visible to later slots of the same type.
	const siblingBindingsByType = new Map<string, SiblingBinding[]>();
	const registerSiblingBinding = (
		credentialType: string,
		value: unknown,
		requestedName?: string,
	) => {
		// A generic-auth binding on a sibling node may belong to a different
		// service than this node calls, so it never qualifies for reuse.
		// (Templated Custom Auth instances do record their serviceHost, but
		// matching it against the node's target URL is the setup card's job.)
		if (GENERIC_AUTH_CREDENTIAL_TYPES.has(credentialType)) return;
		const id = getCredentialId(value);
		if (!id) return;
		if (!isKnownCredentialForType(value, credentialType, availableCredentials)) return;
		const bindings = siblingBindingsByType.get(credentialType) ?? [];
		if (bindings.some((binding) => binding.id === id)) return;
		bindings.push({
			id,
			name: getCredentialName(value) ?? id,
			...(requestedName ? { requestedName } : {}),
		});
		siblingBindingsByType.set(credentialType, bindings);
	};
	for (const node of json.nodes ?? []) {
		for (const [credentialType, value] of Object.entries(node.credentials ?? {})) {
			registerSiblingBinding(credentialType, value);
		}
	}
	for (const savedCreds of existingCredsByNode.values()) {
		for (const [credentialType, value] of Object.entries(savedCreds)) {
			registerSiblingBinding(credentialType, value);
		}
	}

	for (const node of json.nodes ?? []) {
		if (!node.credentials) continue;
		const creds = node.credentials as Record<string, unknown>;
		let nodeMocked = false;

		for (const [key, value] of Object.entries(creds)) {
			// Try 1: restore from existing workflow (preserves the user's chosen credential
			// when the LLM drops the id during an edit — e.g., emits newCredential('name')
			// without the id, which serializes to undefined).
			const existingCreds = node.name ? existingCredsByNode.get(node.name) : undefined;

			// The user asked to create this credential, so no automatic attachment may
			// answer the slot on their behalf — it goes to setup unresolved.
			const wantsNewCredential = preferNewTypes.has(key);
			const requestedName = getRequestedName(requestedCredentialNames, node.name, key);
			const siblings = siblingBindingsByType.get(key) ?? [];
			// A named slot reuses only a sibling of that name. When the builder named an
			// account that no sibling uses, neither a sibling nor the sole stored
			// credential may answer it.
			const sibling = requestedName
				? siblings.find((binding) => namesSameAccount(requestedName, binding))
				: siblings[0];
			const namesAnotherAccount = requestedName !== undefined && siblings.length > 0 && !sibling;

			const recordResolvedCredential = (id: string, name: string) => {
				if (!node.name) return;
				resolvedCredentialsByNode[node.name] ??= [];
				resolvedCredentialsByNode[node.name].push({ type: key, id, name });
			};

			const restoreExistingCredential = async () => {
				if (wantsNewCredential) return false;
				const restored = existingCreds?.[key];
				if (!restored) return false;
				// The builder renamed the slot to another account, so the saved one does not apply.
				const restoredId = getCredentialId(restored);
				if (
					requestedName &&
					restoredId &&
					!namesSameAccount(requestedName, {
						id: restoredId,
						name: getCredentialName(restored) ?? '',
					})
				) {
					return false;
				}
				// Saved Gateway credits stay unless the gateway now rejects the node,
				// for example after the edit moved it to another action.
				if (isAiGatewayManagedCredential(restored) && (await getGatewayRejection(node, key))) {
					return false;
				}
				creds[key] = restored;
				if (restoredId) {
					recordResolvedCredential(restoredId, getCredentialName(restored) ?? restoredId);
				}
				cleanupMockPinData(json, node.name);
				return true;
			};

			// Try 2: reuse a credential of the same type already bound to another
			// node (in the in-flight JSON or the saved workflow). The workflow has
			// already settled on that credential for the service, so a new node of
			// the same service must not re-prompt setup for it.
			const reuseSiblingNodeCredential = async () => {
				if (wantsNewCredential || !sibling) return false;
				if (await findUnreachableModel(node, key, sibling)) return false;
				creds[key] = { id: sibling.id, name: sibling.name };
				recordResolvedCredential(sibling.id, sibling.name);
				cleanupMockPinData(json, node.name);
				return true;
			};

			const mockCredential = (credentialType = key) => {
				const nodeName = node.name ?? '';
				delete creds[key];
				mockedCredentialTypesSet.add(credentialType);
				nodeMocked = true;

				if (nodeName) {
					// Track which credential types were mocked on this node. The node
					// simulation plan forces these nodes to `simulate`, so verification
					// pins them with generated fixtures instead of executing them.
					mockedCredentialsByNode[nodeName] ??= [];
					mockedCredentialsByNode[nodeName].push(credentialType);
				}
			};

			// Wire n8n Connect: attach the managed marker so the saved workflow runs
			// zero-setup in production, and record it as resolved so the agent treats
			// the node as connected (no credential-setup routing). The node stays in
			// the simulation set (`nodeMocked`) so verification pins it instead of
			// spending gateway quota, but it is NOT added to `mockedCredentialsByNode`
			// — that channel means "needs a real credential", which this node doesn't.
			const attachGatewayCredential = async (credentialType = key) => {
				creds[credentialType] = { ...AI_GATEWAY_CREDENTIAL, name: N8N_CONNECT_DISPLAY_NAME };
				await applyManagedAuth(node, credentialType);
				nodeMocked = true;
				if (node.name) {
					resolvedCredentialsByNode[node.name] ??= [];
					const resolved = resolvedCredentialsByNode[node.name];
					// The type may already be recorded when the LLM wrote several slots
					// and an earlier one attached it as its sibling — don't record twice.
					if (!resolved.some((cred) => cred.type === credentialType && cred.id === null)) {
						resolved.push({
							type: credentialType,
							id: null,
							name: N8N_CONNECT_DISPLAY_NAME,
							__aiGatewayManaged: true,
						});
					}
				}
			};

			// With no stored credential for the type, prefer n8n credits over mocking:
			// attach directly if the written type is gateway-supported, else attach to
			// a supported sibling (switching auth to it) and drop the unusable slot.
			// With no gateway option either, still prefer a managed-OAuth sibling —
			// switch auth to it and mock under that type, so setup asks for one-click
			// OAuth instead of an API key.
			const mockOrAttachGateway = async () => {
				// n8n credits is still an existing credential from the user's point of
				// view — they asked to create their own, so don't answer with ours.
				if (wantsNewCredential) {
					mockCredential();
					heldForNewCredentialTypes.add(key);
					return;
				}
				if (!hasStoredCredential(key)) {
					const { rejection, byModel } = await getImplicitGatewayRejection(node, key);
					if (!rejection && (await isGatewayCredentialType(key))) {
						await attachGatewayCredential();
						return;
					}
					const siblingType = byModel ? undefined : await switchToGatewaySibling(node, key);
					if (siblingType) {
						delete creds[key];
						await attachGatewayCredential(siblingType);
						return;
					}
					// Tells the agent why this slot stays open for the user's own credential.
					if (rejection && node.name) gatewayRejectionsByNode[node.name] ??= rejection;
					const managedOAuthSibling = await switchToManagedOAuth(node, key);
					if (managedOAuthSibling) {
						mockCredential(managedOAuthSibling);
						return;
					}
				}
				mockCredential();
			};

			const setupSelection = node.name
				? setupSelections?.[node.name]?.find((selection) => selection.type === key)
				: undefined;
			if (setupSelection?.id === null && (await isGatewayCredentialType(key))) {
				await attachGatewayCredential();
				continue;
			}

			if (value !== undefined && value !== null) {
				// Templated Custom Auth ids are service-agnostic at the type level, so a
				// model-attached reference can silently wire another service's credential
				// (e.g. a Pexels key onto fal.ai nodes). Trust it only when it matches the
				// node's own prior wiring; anything fresh routes through credential setup,
				// where the card offers existing credentials without silently applying one.
				if (key === TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE) {
					const suppliedId = getCredentialId(value);
					const priorId = getCredentialId(existingCreds?.[key]);
					const selectedByUser = setupSelection?.id === suppliedId;
					if (suppliedId !== undefined && (suppliedId === priorId || selectedByUser)) {
						cleanupMockPinData(json, node.name);
						continue;
					}
					if (await restoreExistingCredential()) {
						continue;
					}
					await mockOrAttachGateway();
					continue;
				}
				// Explicit n8n credits: the builder wrote the managed tag as this slot's
				// id. Attach it ahead of the user's own credential (so "use n8n credits"
				// wins even when a stored credential of the type exists), but only when
				// the gateway serves the type or a supported sibling. Otherwise fall
				// through to normal resolution rather than persist an unusable credential.
				if (getCredentialId(value) === AI_GATEWAY_MANAGED_TAG && !wantsNewCredential) {
					if (await canUseGatewayCredits(node, key)) {
						await attachGatewayCredential();
						continue;
					}
					const managedSibling = await resolveSupportedSiblingType(node, key);
					if (managedSibling) {
						delete creds[key];
						await attachGatewayCredential(managedSibling);
						continue;
					}
				}
				if (isKnownCredentialForType(value, key, availableCredentials)) {
					keepGatewayCreditsBackup(creds, key, value, existingCreds?.[key]);
					cleanupMockPinData(json, node.name);
					continue;
				}
				if (await restoreExistingCredential()) {
					continue;
				}
				if (await reuseSiblingNodeCredential()) {
					continue;
				}
				await mockOrAttachGateway();
				continue;
			}

			if (await restoreExistingCredential()) {
				continue;
			}

			if (await reuseSiblingNodeCredential()) {
				continue;
			}

			// The sole-credential fallback is skipped for generic auth types: one
			// type serves every service, so "the only stored credential" may belong
			// to a different service and must not be sent to this node's URL — mock
			// instead so setup asks.
			const credentialsForType = availableCredentials?.get(key);
			if (
				!wantsNewCredential &&
				!namesAnotherAccount &&
				credentialsForType &&
				shouldAutoResolveCredential(key, credentialsForType.length) &&
				!(await findUnreachableModel(node, key, credentialsForType[0]))
			) {
				const [credential] = credentialsForType;
				creds[key] = { id: credential.id, name: credential.name };
				registerSiblingBinding(key, creds[key], requestedName);
				recordResolvedCredential(credential.id, credential.name);
				cleanupMockPinData(json, node.name);
				continue;
			}

			// No stored credential and not gateway-supported — mock: remove the
			// credential key and produce sidecar verification data so the execution
			// engine skips this node during test runs.
			await mockOrAttachGateway();
		}

		if (nodeMocked && node.name) {
			mockedNodeNames.push(node.name);
		}
	}

	// Second pass — required-but-omitted credentials. The first pass only visits
	// slots the LLM wrote; a node missing a slot for a type it requires reaches
	// post-build setup credential-less and surfaces a setup card. Required types
	// come from the node description; silently attach n8n credits when the node has
	// no entry and no stored credential, and the type — or a supported sibling its
	// auth is switched to — is gateway-supported. Otherwise leave it for setup.
	for (const node of json.nodes ?? []) {
		if (!node.name) continue;
		const requiredTypes = await getValidCredentialTypes(ctx, node);
		for (const credType of requiredTypes) {
			const creds = (node.credentials ?? {}) as Record<string, unknown>;
			const existing = creds[credType];
			if (existing !== undefined && existing !== null) continue;
			// Asked-for-fresh types stay open for setup — never pre-answered with credits.
			// Checked before the stored-credential bail so the type is reported as held
			// either way: this pass attaches nothing, so it mocks nothing, and the build
			// result would otherwise carry no trace of the request for the setup call.
			if (preferNewTypes.has(credType)) {
				heldForNewCredentialTypes.add(credType);
				continue;
			}
			if (hasStoredCredential(credType)) continue;

			let managedType = credType;
			const { rejection, byModel } = await getImplicitGatewayRejection(node, credType);
			if (rejection || !(await isGatewayCredentialType(credType))) {
				const siblingType = byModel ? undefined : await switchToGatewaySibling(node, credType);
				if (!siblingType) {
					if (rejection) gatewayRejectionsByNode[node.name] ??= rejection;
					// No n8n-credits option — still prefer a managed-OAuth sibling so
					// setup offers one-click OAuth instead of an API-key form. Nothing
					// is attached; the slot stays open for setup like today.
					await switchToManagedOAuth(node, credType);
					continue;
				}
				managedType = siblingType;
			}

			node.credentials ??= {};
			(node.credentials as Record<string, unknown>)[managedType] = {
				...AI_GATEWAY_CREDENTIAL,
				name: N8N_CONNECT_DISPLAY_NAME,
			};
			await applyManagedAuth(node, managedType);
			resolvedCredentialsByNode[node.name] ??= [];
			resolvedCredentialsByNode[node.name].push({
				type: managedType,
				id: null,
				name: N8N_CONNECT_DISPLAY_NAME,
				__aiGatewayManaged: true,
			});
			// Simulate during verification instead of spending gateway quota.
			if (!mockedNodeNames.includes(node.name)) mockedNodeNames.push(node.name);
		}
	}

	return {
		mockedNodeNames,
		mockedCredentialTypes: [...mockedCredentialTypesSet],
		mockedCredentialsByNode,
		heldForNewCredentialTypes: [...heldForNewCredentialTypes],
		resolvedCredentialsByNode,
		gatewayRejectionsByNode,
		managedAuthSwitches,
	};
}

function getRequestedName(
	names: RequestedCredentialNames | undefined,
	nodeName: string | undefined,
	credentialType: string,
): string | undefined {
	if (!names || !nodeName || !Object.hasOwn(names, nodeName)) return undefined;
	const byType = names[nodeName];
	const name = Object.hasOwn(byType, credentialType) ? byType[credentialType] : undefined;
	return name?.trim() ? name : undefined;
}

function namesSameAccount(requestedName: string, binding: SiblingBinding): boolean {
	const normalize = (name: string) => name.trim().toLowerCase();
	const requested = normalize(requestedName);
	return [binding.name, binding.requestedName].some(
		(name) => name !== undefined && normalize(name) === requested,
	);
}

/**
 * The generated workflow code keeps only the id and the name of a credential. When the
 * credential does not change, keep the saved "Gateway credits as backup" choice.
 */
function keepGatewayCreditsBackup(
	creds: Record<string, unknown>,
	key: string,
	value: unknown,
	saved: unknown,
): void {
	if (typeof value !== 'object' || value === null) return;
	if (typeof saved !== 'object' || saved === null || !('__aiGatewayFallback' in saved)) return;
	if (saved.__aiGatewayFallback !== true) return;
	if (getCredentialId(saved) !== getCredentialId(value)) return;
	creds[key] = { ...value, __aiGatewayFallback: true };
}

function getCredentialId(value: unknown): string | undefined {
	if (typeof value !== 'object' || value === null || !('id' in value)) return undefined;

	const { id } = value;
	if (typeof id !== 'string' || id.trim() === '') return undefined;

	return id;
}

function getCredentialName(value: unknown): string | undefined {
	if (typeof value !== 'object' || value === null || !('name' in value)) return undefined;

	const { name } = value;
	if (typeof name !== 'string' || name.trim() === '') return undefined;

	return name;
}

function isKnownCredentialForType(
	value: unknown,
	credentialType: string,
	availableCredentials: CredentialMap | undefined,
): boolean {
	if (!availableCredentials) return true;

	const id = getCredentialId(value);
	if (!id) return false;

	return (
		availableCredentials.get(credentialType)?.some((credential) => credential.id === id) ?? false
	);
}

/**
 * Legacy cleanup: remove mock pinData markers from workflows saved before the
 * sidecar verification data refactor. New builds never write `_mockedCredential`
 * to `json.pinData`, but old workflows may still have them.
 */
function cleanupMockPinData(json: WorkflowJSON, nodeName: string | undefined): void {
	if (!nodeName || !json.pinData?.[nodeName]) return;
	const items = json.pinData[nodeName];
	if (items.length === 1 && '_mockedCredential' in items[0]) {
		delete json.pinData[nodeName];
	}
}
