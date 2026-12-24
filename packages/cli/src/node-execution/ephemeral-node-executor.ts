import { Logger } from '@n8n/backend-common';
import { CredentialAccessRepository, CredentialsRepository, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { Tool as LangChainTool, type Tool as LangChainToolType } from '@langchain/core/tools';
import { ExecuteContext, StructuredToolkit, SupplyDataContext } from 'n8n-core';
import type {
	CloseFunction,
	ICredentialDataDecryptedObject,
	IExecuteData,
	INode,
	INodeCredentialsDetails,
	INodeExecutionData,
	INodeParameters,
	INodeTypeDescription,
	ITaskDataConnections,
	IWorkflowExecuteAdditionalData,
	NodeEgressFilter,
	NodeOutput,
} from 'n8n-workflow';
import {
	Workflow,
	Node,
	AI_VENDOR_NODE_TYPES,
	assertCredentialAllowsUrl,
	createEmptyRunExecutionData,
	DATA_TABLE_TOOL_NODE_TYPE,
	NodeHelpers,
	NodeConnectionTypes,
} from 'n8n-workflow';
import { UserError } from '@n8n/errors';
import { v4 as uuid } from 'uuid';

import { CredentialsService } from '@/credentials/credentials.service';
import { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { findPolicyViolations, type NonEmptyViolations } from '@/policy/policy-violation.error';
import { stripToolSuffix, withExpressionIsolate } from '@/utils';
import { getBase } from '@/workflow-execute-additional-data';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import { suppliesLanguageModel } from './supplies-language-model';

import {
	isUnsupportedEphemeralNodeOperation,
	unsupportedEphemeralNodeOperationMessage,
} from './node-tool-operation-support';

export type ModelEndpointChecks = {
	readonly egressFilter: NodeEgressFilter;
	/**
	 * Throws when the allowed domains of the node's credential exclude the URL.
	 * A credential that pins its URL allows only that exact URL, as for the base
	 * URL that the node supplies.
	 */
	readonly assertAllowedUrl: (url: string) => void;
	/** Checks each request of the model. A request to a path below a pinned URL counts as that URL. */
	readonly assertAllowedRequestUrl: (url: string) => void;
};

/**
 * The Agent runtime calls this, through the checks of `supplyLanguageModel`,
 * before it sends a credential to a URL. Built-in chat model nodes check the
 * allowed domains of their credential themselves. A community node can omit this
 * check, and outside a workflow the Agent sends the requests, not the node.
 * This check makes the allowed domains apply to every chat model node.
 *
 * As for the OpenAI nodes, the URL of a credential is its pinned URL.
 * The restriction "None" blocks only the HTTP Request and GraphQL nodes. A chat
 * model node is the credential's own node, so a credential without a URL to pin
 * stays usable in it, as it is in a workflow.
 */
function assertCredentialsAllowUrl(
	node: INode,
	credentialData: readonly ICredentialDataDecryptedObject[],
	url: string,
	toCheckedUrl: (url: string, pinnedUrl: unknown) => string = (requestUrl) => requestUrl,
): void {
	for (const data of credentialData) {
		assertCredentialAllowsUrl({
			node,
			credentialData: data,
			url: toCheckedUrl(url, data.url),
			pinnedUrl: typeof data.url === 'string' ? data.url : undefined,
		});
	}
}

/**
 * Lets the model call the endpoints of a pinned base URL. A credential pins a
 * base URL such as `https://api.example.com/v1`, but the model calls paths below
 * it, such as `/v1/chat/completions`. The check of the credential accepts only
 * the exact pinned URL, so this function maps such a request to the pinned URL.
 * The request must keep the query parameters of the pinned URL, because they can
 * select a deployment. Any other URL stays as it is, so the check rejects it.
 */
function requestUrlWithinPinnedUrl(url: string, pinnedUrl: unknown): string {
	if (typeof pinnedUrl !== 'string') return url;
	if (!URL.canParse(url) || !URL.canParse(pinnedUrl)) return url;
	const request = new URL(url);
	const pinned = new URL(pinnedUrl);
	const basePath = pinned.pathname.endsWith('/') ? pinned.pathname : `${pinned.pathname}/`;
	const keepsPinnedQuery = [...new Set(pinned.searchParams.keys())].every((name) => {
		const pinnedValues = pinned.searchParams.getAll(name);
		const requestValues = request.searchParams.getAll(name);
		return (
			requestValues.length === pinnedValues.length &&
			requestValues.every((value, index) => value === pinnedValues[index])
		);
	});
	const isSameOrigin = request.origin === pinned.origin;
	const isPinnedPathOrBelow =
		request.pathname === pinned.pathname || request.pathname.startsWith(basePath);
	return isSameOrigin && isPinnedPathOrBelow && keepsPinnedQuery ? pinnedUrl : url;
}

/** Minimal tool shape for constructing an in-memory single-node execution. */
export type EphemeralWorkflowToolLike = {
	binaryDataAccess?: string[];
	projectId: string;
	nodeType: string;
	nodeTypeVersion: number;
	nodeParameters: INodeParameters;
	credentials?: Record<string, INodeCredentialsDetails> | null;
	/** Ephemeral node name override (defaults to 'Target Node'). */
	nodeName?: string;
	/** Eval-only additionalData decoration (e.g. HTTP mock handler) — never set on production paths. */
	configureAdditionalData?: (additionalData: IWorkflowExecuteAdditionalData) => void;
	/** The `ctx` of the run that starts this execution. Credential checks do not read it. */
	ctx?: OperationContext;
	/**
	 * User the personal route is checked against when the project does not carry
	 * the credential. Absent means that route stays closed.
	 */
	actingUserId?: string;
};

export interface InlineNodeExecutionRequest {
	binaryDataAccess?: string[];
	nodeType: string;
	nodeTypeVersion: number;
	nodeParameters: INodeParameters;
	/** Credential type name → credential instance display name (resolved at execution). */
	credentials?: Record<string, string>;
	/**
	 * Pre-resolved credential ids (e.g. from ToolFromNode which has { id, name } from credentials setup).
	 */
	credentialDetails?: Record<string, INodeCredentialsDetails>;
	inputData: INodeExecutionData[];
	projectId: string;
	/** Ephemeral node name override (defaults to 'Target Node'). */
	nodeName?: string;
	/** Eval-only additionalData decoration (e.g. HTTP mock handler) — never set on production paths. */
	configureAdditionalData?: (additionalData: IWorkflowExecuteAdditionalData) => void;
	/** The `ctx` of the run that starts this execution. Credential checks do not read it. */
	ctx?: OperationContext;
	/**
	 * User the personal route is checked against when the project does not carry
	 * the credential. Absent means that route stays closed.
	 */
	actingUserId?: string;
}

export interface NodeExecutionResult {
	status: 'success' | 'error';
	data: INodeExecutionData[];
	error?: string;
	/** Binary IDs that this execution may return to its caller. */
	binaryDataAccess?: string[];
	/** Set when a policy refused the run. */
	violations?: NonEmptyViolations;
}

type SupplyDataToolOutcome<T> =
	| { ok: true; value: T }
	| { ok: false; error: string; violations?: NonEmptyViolations };

/** The `{ status: 'error' }` result for a caught error, keeping a refusal's violations. */
function errorResult(error: unknown): NodeExecutionResult {
	const violations = findPolicyViolations(error);
	return {
		status: 'error',
		data: [],
		error: getErrorMessage(error),
		...(violations && { violations }),
	};
}

/**
 * Node types that must never run as an agent tool, regardless of RBAC —
 * they grant command execution or arbitrary file-system access, which is a
 * different trust tier than "call an API with a shared credential". This is
 * a defense-in-depth backstop applied to every execution path (chat,
 * published integrations, tasks, workflows), independent of the per-user
 * access checks applied when building the tool list.
 */
export const AGENT_TOOL_NODE_DENYLIST = new Set<string>([
	'n8n-nodes-base.executeCommand',
	'n8n-nodes-base.ssh',
	'n8n-nodes-base.readWriteFile',
	'n8n-nodes-base.readBinaryFile',
	'n8n-nodes-base.readBinaryFiles',
]);

/**
 * Vendor-API nodes the agent runtime can execute even though they aren't
 * marked `usableAsTool`. They expose the full provider API (image generation,
 * audio, files, embeddings, etc.) — not just chat completion — and are
 * designed to back LangChain agents rather than be called as agent tools, so
 * they ship without the flag. This is a backward-compatibility allowance:
 * agents that already have a provider node attached keep executing. Discovery
 * deliberately excludes provider nodes via
 * `AGENT_BUILDER_HIDDEN_AVAILABLE_TOOL_NODE_TYPES`, so no new agent can pick
 * one up.
 *
 * Scope this list to *provider* nodes only. Don't add the agent node itself,
 * the LM Chat sub-models (`lmChatOpenAi`, etc.), or generic LangChain helpers
 * like summarization — those have different semantics.
 */
export const AGENT_PROVIDER_NODE_WHITELIST = new Set<string>([...AI_VENDOR_NODE_TYPES]);

export function isAgentProviderNode(nodeType: string): boolean {
	return AGENT_PROVIDER_NODE_WHITELIST.has(nodeType);
}

/**
 * Two classes of node are legitimate agent tools:
 *
 *   1. Standard nodes whose description carries `usableAsTool: true`. The
 *      node-types resolver can wrap these into a Tool variant on demand
 *      (`convertNodeToAiTool`), and agent-created node tools should use that
 *      `*Tool` node type.
 *   2. Native tool nodes (e.g. `toolWikipedia`, `toolCalculator`) that declare
 *      `outputs: [AiTool]` up front. These never carry `usableAsTool` — they
 *      *are* tools — so a plain `usableAsTool` check rejects them.
 *
 * Accept either signal so the agent runtime works for both families.
 * Provider nodes (see {@link AGENT_PROVIDER_NODE_WHITELIST}) are admitted
 * separately by id at the call site.
 */
export function isUsableAsAgentTool(description: {
	usableAsTool?: unknown;
	outputs?: unknown;
}): boolean {
	if (description.usableAsTool) return true;
	const outputs = description.outputs;
	if (!Array.isArray(outputs)) return false;
	return outputs.some((o: unknown) => {
		if (typeof o === 'string') return o === NodeConnectionTypes.AiTool;
		if (o && typeof o === 'object' && 'type' in o) {
			return o.type === NodeConnectionTypes.AiTool;
		}
		return false;
	});
}

@Service()
export class EphemeralNodeExecutor {
	constructor(
		private readonly nodeTypes: NodeTypes,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly logger: Logger,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly credentialAccessRepository: CredentialAccessRepository,
		private readonly deprecatedNodesValidationService: DeprecatedNodesValidationService,
		private readonly credentialsService: CredentialsService,
	) {}

	/**
	 * Resolve credential type + display name to IDs for workflow execution,
	 * scoped to the project's accessible credentials.
	 */
	private async resolveInlineCredentials(
		projectId: string,
		credentials?: Record<string, string>,
	): Promise<Record<string, INodeCredentialsDetails> | null> {
		if (!credentials || Object.keys(credentials).length === 0) {
			return null;
		}

		const accessible = await this.credentialsRepository.findCredentialsUsableInProject(projectId);

		const resolved: Record<string, INodeCredentialsDetails> = {};

		for (const [credType, credName] of Object.entries(credentials)) {
			const matches = accessible.filter(
				(c) => c.type === credType && c.name.toLowerCase() === credName.toLowerCase(),
			);

			if (matches.length === 0) {
				throw new UserError(
					`No accessible credential found for type "${credType}" with name "${credName}"`,
					{ extra: { credType, credName } },
				);
			}

			if (matches.length > 1) {
				throw new UserError(
					`Multiple credentials match type "${credType}" with name "${credName}". Use a unique credential name.`,
					{ extra: { credType, credName } },
				);
			}

			const entity = matches[0];
			resolved[credType] = { id: entity.id, name: entity.name };
		}

		return resolved;
	}

	private async verifyCredentialDetailsForProject(
		projectId: string,
		details: Record<string, INodeCredentialsDetails>,
		actingUserId?: string,
	): Promise<Record<string, INodeCredentialsDetails>> {
		const verified: Record<string, INodeCredentialsDetails> = {};
		const missed: Array<{ credType: string; id: string }> = [];

		for (const [credType, d] of Object.entries(details)) {
			// Managed credentials have no stored row — the gateway mints them per
			// execution (CredentialsHelper.getDecrypted) — so skip the project lookup.
			if (d.__aiGatewayManaged) {
				verified[credType] = { id: null, name: d.name, __aiGatewayManaged: true };
				continue;
			}

			if (!d.id) {
				throw new UserError(
					`Credential reference for "${credType}" is missing an id (required for execution).`,
					{ extra: { credType, name: d.name } },
				);
			}

			const [credential] = await this.credentialsRepository.findCredentialsUsableInProject(
				projectId,
				[d.id],
			);

			if (!credential) {
				// No acting user: the personal route stays closed. Throw here so a
				// later slot is not consulted first.
				if (!actingUserId) return await this.throwInaccessibleCredential(credType, d.id);
				missed.push({ credType, id: d.id });
				continue;
			}

			this.assertCredentialSlotType(credType, credential);
			verified[credType] = {
				id: credential.id,
				name: credential.name,
			};
		}

		if (missed.length === 0 || !actingUserId) return verified;

		const personal = await this.credentialsService.findPersonalRouteCredentials(
			actingUserId,
			projectId,
			missed.map((miss) => miss.id),
		);
		const personalById = new Map(personal.map((credential) => [credential.id, credential]));
		for (const miss of missed) {
			const credential = personalById.get(miss.id);
			if (!credential) return await this.throwInaccessibleCredential(miss.credType, miss.id);
			this.assertCredentialSlotType(miss.credType, credential);
			verified[miss.credType] = {
				id: credential.id,
				name: credential.name,
			};
		}

		return verified;
	}

	private assertCredentialSlotType(
		credType: string,
		credential: { id: string; name: string; type: string },
	): void {
		if (credential.type === credType) return;
		throw new UserError(
			`Credential "${credential.name}" has type "${credential.type}" but the node expects credential slot "${credType}".`,
			{
				extra: {
					credType,
					actualType: credential.type,
					credentialId: credential.id,
				},
			},
		);
	}

	private async throwInaccessibleCredential(
		credType: string,
		credentialId: string,
	): Promise<never> {
		const [currentCredential] = await this.credentialAccessRepository.findCredentialNames([
			credentialId,
		]);
		const name = currentCredential ? ` "${currentCredential.name}"` : '';
		throw new UserError(
			`Credential${name} with ID "${credentialId}" is not accessible or does not exist.`,
			{ extra: { credType, credentialId } },
		);
	}

	private validateNodeForExecution(
		nodeType: string,
		typeVersion: number,
		nodeParameters: INodeParameters,
	): void {
		// Strip `Tool` / `HitlTool` so the tool-wrapped forms of a denylisted node are caught too.
		if (AGENT_TOOL_NODE_DENYLIST.has(stripToolSuffix(nodeType))) {
			throw new UserError('Node type is not permitted for agent tool execution', {
				extra: { nodeType },
			});
		}

		const resolved = this.nodeTypes.getByNameAndVersion(nodeType, typeVersion);

		if (!isUsableAsAgentTool(resolved.description) && !isAgentProviderNode(nodeType)) {
			throw new UserError('Node is not usable as a tool', { extra: { nodeType } });
		}

		if (resolved.description.group.includes('trigger')) {
			throw new UserError('Trigger nodes cannot be executed standalone', { extra: { nodeType } });
		}

		const operation = nodeParameters.operation;

		if (isUnsupportedEphemeralNodeOperation(operation)) {
			throw new UserError(unsupportedEphemeralNodeOperationMessage(operation), {
				extra: { nodeType, operation },
			});
		}
	}

	/**
	 * Every node run goes through `executeNodeDirectly` or `withSupplyDataTool`, so both call
	 * this. Not a `WorkflowRunner` run, so `workflowExecuteBefore` never polices it.
	 * It also refuses deprecated nodes, as saving a workflow does.
	 */
	private async enforceRunPolicy(node: INode, projectId: string) {
		this.deprecatedNodesValidationService.validateAgentTool(node);

		await this.policyEnforcementService.enforceWorkflowStart(
			{ workflow: { id: null, name: node.name, nodes: [node], artifactKind: 'agent' }, projectId },
			{ kind: 'system', reason: 'execution' },
		);
	}

	/**
	 * Assemble the shared pieces (node, ephemeral workflow, additionalData,
	 * execute data) both context classes need. Keeps `executeNodeDirectly` and
	 * `withSupplyDataTool` from drifting — the setup is identical up to the
	 * choice of context class.
	 */
	private async buildEphemeralContextParts(
		tool: EphemeralWorkflowToolLike,
		inputItems: INodeExecutionData[],
	) {
		const node: INode = {
			id: uuid(),
			name: tool.nodeName ?? 'Target Node',
			type: tool.nodeType,
			typeVersion: tool.nodeTypeVersion,
			position: [0, 0],
			parameters: tool.nodeParameters,
			credentials: tool.credentials ?? undefined,
		};
		const workflow = new Workflow({
			nodes: [node],
			connections: {},
			active: false,
			nodeTypes: this.nodeTypes,
		});
		const additionalData = await getBase({ projectId: tool.projectId });
		if (tool.nodeType === DATA_TABLE_TOOL_NODE_TYPE) {
			// Data Table uses separate project authorization and an ephemeral workflow has no owner fallback.
			additionalData.dataTableProjectId = tool.projectId;
		}
		tool.configureAdditionalData?.(additionalData);
		const runExecutionData = createEmptyRunExecutionData();
		runExecutionData.binaryDataAccess = tool.binaryDataAccess;
		const inputData: ITaskDataConnections = { main: [inputItems] };
		const executeData: IExecuteData = { node, data: inputData, source: null };
		const mode = 'internal' as const;
		return {
			node,
			workflow,
			additionalData,
			runExecutionData,
			inputData,
			executeData,
			mode,
		};
	}

	/**
	 * Lets an Agent use a chat model node as its model, also a node from a
	 * community package. The node builds its model config with its own code and
	 * credential, as in a workflow, so the Agent needs no code for each provider.
	 * The project check, the run policy and the allowed domains of the credential
	 * still apply. The resources of the node close when the callback returns, so
	 * the callback must not keep the response.
	 */
	async supplyLanguageModel<T>(
		tool: EphemeralWorkflowToolLike,
		onModel: (response: unknown, endpoint: ModelEndpointChecks) => Promise<T>,
	): Promise<T> {
		const nodeType = this.nodeTypes.getByNameAndVersion(tool.nodeType, tool.nodeTypeVersion);
		if (!suppliesLanguageModel(nodeType)) {
			throw new UserError(`Node "${tool.nodeType}" does not supply a language model`);
		}
		const { supplyData } = nodeType;

		const credentials = await this.verifyCredentialDetailsForProject(
			tool.projectId,
			tool.credentials ?? {},
			tool.actingUserId,
		);
		const parts = await this.buildEphemeralContextParts({ ...tool, credentials }, []);
		await this.enforceRunPolicy(parts.node, tool.projectId);
		const closeFunctions: CloseFunction[] = [];
		const context = new SupplyDataContext(
			parts.workflow,
			parts.node,
			parts.additionalData,
			parts.mode,
			parts.runExecutionData,
			0,
			[],
			parts.inputData,
			NodeConnectionTypes.AiLanguageModel,
			parts.executeData,
			closeFunctions,
		);

		try {
			return await withExpressionIsolate(parts.workflow, async () => {
				const { response, closeFunction } = await supplyData.call(context, 0);
				if (closeFunction) closeFunctions.push(closeFunction);
				const credentialData = await this.restrictableCredentialData(
					context,
					context.getNode(),
					nodeType.description,
				);
				return await onModel(response, {
					egressFilter: context.helpers.getSecureEgressFilter(),
					assertAllowedUrl: (url) => assertCredentialsAllowUrl(parts.node, credentialData, url),
					assertAllowedRequestUrl: (url) =>
						assertCredentialsAllowUrl(parts.node, credentialData, url, requestUrlWithinPinnedUrl),
				});
			});
		} finally {
			await this.closeAll(closeFunctions, 'model');
		}
	}

	/**
	 * Reads the node's credentials once, so the model can check every request
	 * against them. A Gateway credential is left out: it has no allowed domains,
	 * and each read mints a new token. A credential that the node parameters hide
	 * is left out too, because the node does not use it and cannot read it.
	 */
	private async restrictableCredentialData(
		context: SupplyDataContext,
		node: INode,
		description: INodeTypeDescription,
	): Promise<ICredentialDataDecryptedObject[]> {
		// The same visibility check as the node's own credential read, on the same parameters.
		const parameters = context.additionalData.currentNodeParameters ?? node.parameters;
		const isShown = (type: string) => {
			const slot = description.credentials?.find(({ name }) => name === type);
			return (
				slot !== undefined &&
				NodeHelpers.displayParameter(parameters, slot, node, description, node.parameters)
			);
		};
		const types = Object.entries(node.credentials ?? {})
			.filter(([type, details]) => isShown(type) && !details.__aiGatewayManaged)
			.map(([type]) => type);
		return await Promise.all(types.map(async (type) => await context.getCredentials(type, 0)));
	}

	/** Runs every close function, so one that fails does not keep the others open. */
	private async closeAll(
		closeFunctions: readonly CloseFunction[],
		resource: 'model' | 'tool',
	): Promise<void> {
		for (const closeFunction of closeFunctions) {
			try {
				await closeFunction();
			} catch (error) {
				this.logger.warn('Error closing a resource', { resource, error });
			}
		}
	}

	/**
	 * Execute a node directly without persisting a workflow or execution to the DB.
	 * Mirrors the pattern from WorkflowExecute.executeNode and DynamicNodeParametersService.
	 */
	private async executeNodeDirectly(
		tool: EphemeralWorkflowToolLike,
		inputItems: INodeExecutionData[],
	): Promise<NodeExecutionResult> {
		let output: NodeOutput | undefined;
		try {
			const parts = await this.buildEphemeralContextParts(tool, inputItems);
			await this.enforceRunPolicy(parts.node, tool.projectId);

			const context = new ExecuteContext(
				parts.workflow,
				parts.node,
				parts.additionalData,
				parts.mode,
				parts.runExecutionData,
				0,
				inputItems,
				parts.inputData,
				parts.executeData,
				[],
			);

			const nodeType = this.nodeTypes.getByNameAndVersion(tool.nodeType, tool.nodeTypeVersion);

			const executionResult = await withExpressionIsolate(
				parts.workflow,
				async (): Promise<NodeExecutionResult> => {
					if (!nodeType.execute) {
						return {
							status: 'error',
							data: [],
							error: 'Node type does not have an execute method',
						};
					}
					output =
						nodeType instanceof Node
							? await nodeType.execute(context)
							: await nodeType.execute.call(context);
					if (!Array.isArray(output) || !output[0]) {
						return { status: 'error', data: [], error: 'No output data' };
					}
					return { status: 'success', data: output[0] };
				},
			);
			return parts.runExecutionData.binaryDataAccess?.length
				? { ...executionResult, binaryDataAccess: parts.runExecutionData.binaryDataAccess }
				: executionResult;
		} catch (error) {
			const result = errorResult(error);
			this.logger.debug('Node execution failed', { nodeType: tool.nodeType, error: result.error });
			return result;
		}
	}

	/** Resolve input expressions in the same context as a standalone node tool. */
	async evaluateExpressions(
		tool: EphemeralWorkflowToolLike,
		expressions: Record<string, string>,
		inputItems: INodeExecutionData[],
	): Promise<Record<string, unknown>> {
		const parts = await this.buildEphemeralContextParts(tool, inputItems);
		const context = new ExecuteContext(
			parts.workflow,
			parts.node,
			parts.additionalData,
			parts.mode,
			parts.runExecutionData,
			0,
			inputItems,
			parts.inputData,
			parts.executeData,
			[],
		);

		return await withExpressionIsolate(parts.workflow, async () => {
			const resolved: Record<string, unknown> = {};
			for (const [name, expression] of Object.entries(expressions)) {
				try {
					// evaluateExpression adds the leading '=' itself.
					resolved[name] = context.evaluateExpression(expression.slice(1));
				} catch (error) {
					throw new UserError(`Cannot resolve input "${name}": ${getErrorMessage(error)}`, {
						cause: error,
					});
				}
			}
			return resolved;
		});
	}

	async executeInline(request: InlineNodeExecutionRequest): Promise<NodeExecutionResult> {
		// Validation failures (unknown node type, trigger nodes, blacklisted
		// operations like send-and-wait) need to surface to the agent as a
		// tool error rather than crashing silently. Returning the standard
		// `{ status: 'error', error }` shape lets node tools surface the error
		// to the LLM and lets the ExecutionRecorder record it as a failed tool
		// call in the session timeline.
		try {
			this.validateNodeForExecution(
				request.nodeType,
				request.nodeTypeVersion,
				request.nodeParameters,
			);
		} catch (error) {
			const message = getErrorMessage(error);
			this.logger.debug('Node execution validation failed', {
				nodeType: request.nodeType,
				error: message,
			});
			return {
				status: 'error',
				data: [],
				error: `Cannot execute node "${request.nodeType}": ${message}`,
			};
		}

		const fromNames =
			(await this.resolveInlineCredentials(request.projectId, request.credentials)) ?? {};

		let fromDetails: Record<string, INodeCredentialsDetails> = {};
		if (request.credentialDetails && Object.keys(request.credentialDetails).length > 0) {
			fromDetails = await this.verifyCredentialDetailsForProject(
				request.projectId,
				request.credentialDetails,
				request.actingUserId,
			);
		}

		const mergedCredentials =
			Object.keys(fromNames).length === 0 && Object.keys(fromDetails).length === 0
				? null
				: { ...fromNames, ...fromDetails };

		const tool: EphemeralWorkflowToolLike = {
			binaryDataAccess: request.binaryDataAccess,
			projectId: request.projectId,
			nodeType: request.nodeType,
			nodeTypeVersion: request.nodeTypeVersion,
			nodeParameters: request.nodeParameters,
			credentials: mergedCredentials,
			nodeName: request.nodeName,
			configureAdditionalData: request.configureAdditionalData,
			ctx: request.ctx,
		};

		// Native tool nodes (toolWikipedia, toolCalculator, etc.) expose their real
		// behavior via `supplyData`, which returns a LangChain `Tool`. Calling their
		// `execute` method bypasses that and loses the LLM's arguments. Pick the
		// right path based on which method the node implements.
		const nodeType = this.nodeTypes.getByNameAndVersion(tool.nodeType, tool.nodeTypeVersion);
		if (typeof nodeType.supplyData === 'function') {
			return await this.invokeSupplyDataTool(tool, request.inputData);
		}

		// TODO: for nodes with send and wait operations implement persistent workflows to handle the wait logic
		return await this.executeNodeDirectly(tool, request.inputData);
	}

	/**
	 * Instantiate the LangChain tool (or toolkit) that a `supplyData` node
	 * exposes, run a caller-supplied action against it, and clean up. Both
	 * invocation (with LLM args) and schema introspection (at tool-registration
	 * time) need the same setup/teardown, so they share this helper.
	 *
	 * `supplyData` legitimately returns either a single LangChain `Tool` or a
	 * `StructuredToolkit` (the shape MCP client nodes produce — see
	 * `SupplyDataToolResponse` in `@n8n/core`). Callers branch on which shape
	 * arrived; a `null`/malformed response is treated as an error.
	 */
	private async withSupplyDataTool<T>(
		tool: EphemeralWorkflowToolLike,
		inputItems: INodeExecutionData[],
		onTool: (response: LangChainToolType | StructuredToolkit) => Promise<T> | T,
	): Promise<SupplyDataToolOutcome<T>> {
		const closeFunctions: CloseFunction[] = [];

		try {
			const parts = await this.buildEphemeralContextParts(tool, inputItems);
			await this.enforceRunPolicy(parts.node, tool.projectId);

			const context = new SupplyDataContext(
				parts.workflow,
				parts.node,
				parts.additionalData,
				parts.mode,
				parts.runExecutionData,
				0,
				inputItems,
				parts.inputData,
				NodeConnectionTypes.AiTool,
				parts.executeData,
				closeFunctions,
			);

			const nodeType = this.nodeTypes.getByNameAndVersion(tool.nodeType, tool.nodeTypeVersion);
			const supplyData = nodeType.supplyData;
			if (typeof supplyData !== 'function') {
				return { ok: false, error: 'Node does not implement supplyData' };
			}

			return await withExpressionIsolate(parts.workflow, async () => {
				const supplyDataResult = await supplyData.call(context, 0);
				const response = supplyDataResult.response as
					| LangChainToolType
					| StructuredToolkit
					| undefined;

				if (response instanceof StructuredToolkit) {
					return { ok: true, value: await onTool(response) };
				}
				if (response && typeof response.invoke === 'function') {
					return { ok: true, value: await onTool(response) };
				}
				return {
					ok: false,
					error: `Node "${tool.nodeType}" did not return a valid LangChain tool or toolkit`,
				};
			});
		} catch (error) {
			const violations = findPolicyViolations(error);
			return { ok: false, error: getErrorMessage(error), ...(violations && { violations }) };
		} finally {
			await this.closeAll(closeFunctions, 'tool');
		}
	}

	/**
	 * Run a native tool node (one with `supplyData`) by instantiating its
	 * LangChain tool and invoking that tool with the LLM's arguments. Mirrors
	 * the pattern in `scaling/job-processor.ts:invokeTool` but scoped to the
	 * ephemeral, single-node execution the agent runtime wants.
	 *
	 * MCP client nodes return a `StructuredToolkit` (multiple LangChain tools
	 * keyed by MCP method) rather than a single tool — the ephemeral runtime
	 * currently treats one `AgentJsonToolRef` as one invocable target, so
	 * toolkit dispatch is surfaced as an explicit error. Proper per-method
	 * expansion is tracked separately.
	 */
	private async invokeSupplyDataTool(
		tool: EphemeralWorkflowToolLike,
		inputItems: INodeExecutionData[],
	): Promise<NodeExecutionResult> {
		// The LLM's structured input is the first inputItem's `json` (see
		// node-tool-factory.ts). Pass it straight through to the LangChain tool.
		const toolArgs = (inputItems[0]?.json ?? {}) as Record<string, unknown>;

		const result = await this.withSupplyDataTool(tool, inputItems, async (response) => {
			if (response instanceof StructuredToolkit) {
				// TODO(AGENT-26 follow-up): expand toolkit members into per-method
				// BuiltTools at registration so the LLM can name the specific MCP
				// tool to dispatch. For now, fail with a clear message rather than
				// silently invoke a non-existent `.invoke` on the toolkit.
				throw new Error(
					`Node "${tool.nodeType}" returned a StructuredToolkit (${response.tools.length} tools); multi-tool dispatch via the ephemeral runtime isn't supported yet.`,
				);
			}
			return (await response.invoke(toolArgs)) as unknown;
		});

		if (!result.ok) {
			this.logger.debug('supplyData tool invocation failed', {
				nodeType: tool.nodeType,
				error: result.error,
			});
			return {
				status: 'error',
				data: [],
				error: result.error,
				...(result.violations && { violations: result.violations }),
			};
		}

		return {
			status: 'success',
			data: [{ json: { response: result.value as INodeExecutionData['json'] } }],
		};
	}

	/**
	 * Instantiate the LangChain tool a `supplyData` node exposes and return its
	 * Zod schema (if it's a StructuredTool / DynamicStructuredTool / N8nTool).
	 * Used by the tool factory at registration time so the schema the LLM sees
	 * matches what `tool.invoke(args)` will zod-parse against at call time.
	 *
	 * Returns `null` when the tool has no structured schema (base `Tool` /
	 * `DynamicTool` — caller falls back to `{ input: string }`) or when
	 * introspection fails because a credential is missing or inaccessible to the
	 * project, or the MCP server is unreachable. Failures do not stop registration.
	 */
	async introspectSupplyDataToolSchema(tool: EphemeralWorkflowToolLike): Promise<unknown> {
		let credentials = tool.credentials;
		if (credentials && Object.keys(credentials).length > 0) {
			try {
				credentials = await this.verifyCredentialDetailsForProject(
					tool.projectId,
					credentials,
					tool.actingUserId,
				);
			} catch (error) {
				this.logger.warn('supplyData tool introspection failed', {
					nodeType: tool.nodeType,
					error: getErrorMessage(error),
				});
				return null;
			}
		}

		const result = await this.withSupplyDataTool({ ...tool, credentials }, [], (response) => {
			// Toolkits hold multiple tools, each with its own schema — there's no
			// single Zod schema to hand back. Return null so the factory falls
			// through to its `{ input: string }` default; proper per-method
			// introspection ships with multi-tool expansion.
			if (response instanceof StructuredToolkit) return null;
			if (response instanceof LangChainTool) return null;
			const maybeSchema = (response as unknown as { schema?: unknown }).schema;
			return maybeSchema ?? null;
		});

		if (!result.ok) {
			// Warn (not debug) so MCP / credential introspection bugs surface in the
			// normal dev loop — registration continues either way via `null`, but an
			// invisible failure here has historically been a source of "why is the
			// LLM being told a different schema than the one it's called against?".
			this.logger.warn('supplyData tool introspection failed', {
				nodeType: tool.nodeType,
				error: result.error,
			});
			return null;
		}

		return result.value;
	}
}
