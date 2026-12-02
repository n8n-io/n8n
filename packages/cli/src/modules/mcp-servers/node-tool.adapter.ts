import {
	formatAgentConfigZodError,
	isAgentToolNodeType,
	isMcpServerNodeToolUrlExpression,
	type McpServerNodeTool,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	NodeToolPort,
	type NodeToolCheck,
	type NodeToolRefusal,
	type NodeToolRunOptions,
	type NodeToolRunResult,
	type WorkflowToolInputSchema,
} from '@n8n/backend-module-mcp-servers';
import { CredentialsFinderService } from '@n8n/backend-services';
import { CredentialsRepository, type User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import type { JSONSchema7 } from 'json-schema';
import {
	isNodeParameters,
	NodeHelpers,
	type IDataObject,
	type INode,
	type INodeCredentialsDetails,
	type INodeParameters,
	type INodeType,
} from 'n8n-workflow';
import { setTimeout as sleep } from 'node:timers/promises';

import { findUsableMcpCredential } from '@/modules/mcp-registry/mcp-credential-access';
import { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { checkAiGatewayEligibility } from '@/services/ai-gateway-eligibility';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { stripToolSuffix } from '@/utils';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

const NO_INPUT: WorkflowToolInputSchema = {
	type: 'object',
	properties: {},
	additionalProperties: false,
};

const ANY_INPUT: WorkflowToolInputSchema = { type: 'object', additionalProperties: true };

type NodeToolCredential = NonNullable<McpServerNodeTool['credentials']>[string];

type CallInput = { ok: true; input: IDataObject } | { ok: false; message: string };

type PreparedNode =
	| { ok: true; parameters: INodeParameters; name: string; type: INodeType }
	| { ok: false; message: string };

export function nodeToolDescription(node: INode, nodeType: INodeType): string {
	return NodeHelpers.getToolDescriptionForNode(node, nodeType);
}

function isDataObject(value: unknown): value is IDataObject {
	return isRecord(value);
}

function parametersOf(node: McpServerNodeTool): INodeParameters | null {
	return isNodeParameters(node.nodeParameters) ? node.nodeParameters : null;
}

function isGatewayManaged(credential: NodeToolCredential): boolean {
	return '__aiGatewayManaged' in credential;
}

function storedCredentials(node: McpServerNodeTool): Array<[slot: string, id: string]> {
	return Object.entries(node.credentials ?? {}).flatMap(
		([slot, credential]): Array<[string, string]> =>
			credential.id && !isGatewayManaged(credential) ? [[slot, credential.id]] : [],
	);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function toExecutorCredentials(
	node: McpServerNodeTool,
): Record<string, INodeCredentialsDetails> | undefined {
	const entries = Object.entries(node.credentials ?? {}).flatMap(
		([slot, credential]): Array<[string, INodeCredentialsDetails]> => {
			if (isGatewayManaged(credential)) {
				return [[slot, { id: null, name: credential.name, __aiGatewayManaged: true }]];
			}
			return credential.id ? [[slot, { id: credential.id, name: credential.name }]] : [];
		},
	);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function toInputSchema(schema: JSONSchema7 | null): WorkflowToolInputSchema | null {
	if (schema?.type !== 'object') return null;
	return {
		type: 'object',
		...(isRecord(schema.properties) && { properties: schema.properties }),
		...(schema.required && { required: schema.required }),
		additionalProperties:
			typeof schema.additionalProperties === 'boolean' || isRecord(schema.additionalProperties)
				? schema.additionalProperties
				: true,
	};
}

function stringInput(description: string): WorkflowToolInputSchema {
	return {
		type: 'object',
		properties: { input: { type: 'string', description } },
		required: ['input'],
		additionalProperties: false,
	};
}

async function nodeExecution() {
	const { EphemeralNodeExecutor, isUsableAsAgentTool, AGENT_TOOL_NODE_DENYLIST } = await import(
		'@/node-execution/ephemeral-node-executor.js'
	);
	const { resolveToolNodeType } = await import('@/node-execution/resolve-tool-node-type.js');
	return {
		executor: Container.get(EphemeralNodeExecutor),
		isUsableAsAgentTool,
		denylist: AGENT_TOOL_NODE_DENYLIST,
		resolveToolNodeType,
	};
}

async function fromAiHelpers() {
	const [{ createZodSchemaFromArgs, extractFromAIParameters }, { zodToJsonSchema }] =
		await Promise.all([
			import('@n8n/ai-utilities/fromai-helpers'),
			import('@n8n/ai-utilities/json-schema'),
		]);
	return { createZodSchemaFromArgs, extractFromAIParameters, zodToJsonSchema };
}

@Service()
export class NodeToolAdapter extends NodeToolPort {
	constructor(
		private readonly logger: Logger,
		private readonly nodeTypes: NodeTypes,
		private readonly credentialsFinder: CredentialsFinderService,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly policyEnforcement: PolicyEnforcementService,
		private readonly aiGateway: AiGatewayService,
		private readonly deprecatedNodes: DeprecatedNodesValidationService,
	) {
		super();
	}

	async check(user: User, projectId: string, node: McpServerNodeTool): Promise<NodeToolCheck> {
		const prepared = await this.prepare(node);
		if (!prepared.ok) return prepared;
		const toolRef = { type: 'node' as const, name: node.name, node };
		const { validateNodeToolConfigs, validateNodeToolExpressions } = await import(
			'@/modules/agents/utils/node-tool-validation.js'
		);
		try {
			validateNodeToolExpressions([toolRef]);
		} catch (error) {
			return { ok: false, message: errorMessage(error) };
		}
		const configError = await validateNodeToolConfigs([toolRef]);
		if (configError) return { ok: false, message: configError };

		for (const [, id] of storedCredentials(node)) {
			if (!(await findUsableMcpCredential(this.credentialsFinder, id, user))) {
				return { ok: false, message: `Credential "${id}" is missing or inaccessible.` };
			}
		}
		if (await this.missingProjectCredential(projectId, node)) {
			return { ok: false, message: 'A credential of the node is not available in the project.' };
		}

		const inode = this.toNode(node, prepared.name, prepared.parameters);
		const decision = await this.policyEnforcement.evaluateWorkflowStart({
			workflow: { id: null, name: node.name, nodes: [inode], artifactKind: 'agent' },
			projectId,
		});
		if (decision.violations.length > 0) {
			return { ok: false, message: decision.violations[0].message };
		}

		const gatewayError = await this.gatewayError(inode, node, prepared.type);
		if (gatewayError) return { ok: false, message: gatewayError };

		return { ok: true, description: nodeToolDescription(inode, prepared.type) };
	}

	async unavailableReason(
		projectId: string,
		node: McpServerNodeTool,
	): Promise<NodeToolRefusal | null> {
		if (!(await this.prepare(node)).ok) return 'node_unavailable';
		return (await this.missingProjectCredential(projectId, node)) ? 'credential_unavailable' : null;
	}

	async inputSchema(projectId: string, node: McpServerNodeTool): Promise<WorkflowToolInputSchema> {
		try {
			const prepared = await this.prepare(node);
			if (!prepared.ok) return ANY_INPUT;
			const { createZodSchemaFromArgs, extractFromAIParameters, zodToJsonSchema } =
				await fromAiHelpers();
			const args = extractFromAIParameters(prepared.parameters);
			if (args.length > 0) {
				return toInputSchema(zodToJsonSchema(createZodSchemaFromArgs(args))) ?? ANY_INPUT;
			}
			if (typeof prepared.type.supplyData !== 'function') return NO_INPUT;
			const { executor } = await nodeExecution();
			const introspected = await executor.introspectSupplyDataToolSchema({
				projectId,
				nodeType: prepared.name,
				nodeTypeVersion: node.nodeTypeVersion,
				nodeParameters: prepared.parameters,
				credentials: toExecutorCredentials(node) ?? null,
			});
			return (
				toInputSchema(zodToJsonSchema(introspected)) ??
				stringInput(prepared.type.description.description)
			);
		} catch (error) {
			this.logger.warn('The input schema of a node tool failed', {
				nodeType: node.nodeType,
				error: errorMessage(error),
			});
			return ANY_INPUT;
		}
	}

	async run(
		projectId: string,
		node: McpServerNodeTool,
		input: Record<string, unknown>,
		{ waitMs }: NodeToolRunOptions,
	): Promise<NodeToolRunResult> {
		const prepared = await this.prepare(node);
		if (!prepared.ok) return { status: 'refused', reason: 'node_unavailable' };
		const callInput = await this.callInput(prepared.parameters, prepared.type, input);
		if (!callInput.ok) return { status: 'invalid_input', message: callInput.message };

		const { executor } = await nodeExecution();
		const execution = executor.executeInline({
			nodeType: prepared.name,
			nodeTypeVersion: node.nodeTypeVersion,
			nodeParameters: prepared.parameters,
			credentialDetails: toExecutorCredentials(node),
			inputData: [{ json: callInput.input }],
			projectId,
		});
		const finished = execution.then(() => undefined).catch(() => undefined);
		const outcome = execution.then(
			(result): NodeToolRunResult => {
				if (result.status === 'success') {
					return { status: 'success', output: result.data.map((item) => item.json), finished };
				}
				if (result.violations) return { status: 'refused', reason: 'node_unavailable' };
				this.logger.warn('A node tool of a custom MCP server failed', {
					nodeType: node.nodeType,
					error: result.error,
				});
				const message = result.error ?? `Node "${node.nodeType}" failed to execute`;
				return { status: 'error', message: `Error: ${message}`, finished };
			},
			(error: unknown): NodeToolRunResult => {
				if (error instanceof UserError) {
					return { status: 'refused', reason: 'credential_unavailable' };
				}
				this.logger.error('A node tool of a custom MCP server failed', {
					nodeType: node.nodeType,
					error: errorMessage(error),
				});
				const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
				return { status: 'error', message, finished };
			},
		);
		const timer = new AbortController();
		const waited = sleep(waitMs, undefined, { signal: timer.signal })
			.catch(() => undefined)
			.then((): NodeToolRunResult => ({ status: 'running', finished }));
		const result = await Promise.race([outcome, waited]);
		timer.abort();
		return result;
	}

	private async callInput(
		parameters: INodeParameters,
		nodeType: INodeType,
		input: Record<string, unknown>,
	): Promise<CallInput> {
		const { createZodSchemaFromArgs, extractFromAIParameters } = await fromAiHelpers();
		const args = extractFromAIParameters(parameters);
		if (args.length > 0) {
			const parsed = createZodSchemaFromArgs(args).safeParse(input);
			if (!parsed.success) return { ok: false, message: formatAgentConfigZodError(parsed.error) };
			return { ok: true, input: isDataObject(parsed.data) ? parsed.data : {} };
		}
		if (typeof nodeType.supplyData === 'function') {
			return { ok: true, input: isDataObject(input) ? input : {} };
		}
		return { ok: true, input: {} };
	}

	private toNode(
		node: McpServerNodeTool,
		nodeTypeName: string,
		parameters: INodeParameters,
	): INode {
		return {
			id: node.name,
			name: node.name,
			type: nodeTypeName,
			typeVersion: node.nodeTypeVersion,
			position: [0, 0],
			parameters,
			credentials: toExecutorCredentials(node),
		};
	}

	private async prepare(node: McpServerNodeTool): Promise<PreparedNode> {
		const parameters = parametersOf(node);
		if (!parameters) return { ok: false, message: 'The node has invalid parameters.' };
		if (isMcpServerNodeToolUrlExpression(node.nodeType, parameters.url)) {
			return { ok: false, message: 'The URL of an HTTP Request tool must be a fixed value.' };
		}
		const refused = {
			ok: false,
			message: `The node "${node.nodeType}" cannot be a tool.`,
		} as const;
		const { isUsableAsAgentTool, denylist, resolveToolNodeType } = await nodeExecution();
		const name = resolveToolNodeType(node.nodeType, node.nodeTypeVersion);
		if (!isAgentToolNodeType(name) || denylist.has(stripToolSuffix(name))) return refused;
		let type: INodeType;
		try {
			type = this.nodeTypes.getByNameAndVersion(name, node.nodeTypeVersion);
		} catch {
			return refused;
		}
		if (!isUsableAsAgentTool(type.description) || type.description.group.includes('trigger')) {
			return refused;
		}
		try {
			this.deprecatedNodes.validateAgentTool(this.toNode(node, name, parameters));
		} catch {
			return refused;
		}
		return { ok: true, parameters, name, type };
	}

	private async missingProjectCredential(
		projectId: string,
		node: McpServerNodeTool,
	): Promise<boolean> {
		const credentials = storedCredentials(node);
		if (credentials.length === 0) return false;
		const usable = await this.credentialsRepository.findCredentialsUsableInProject(
			projectId,
			credentials.map(([, id]) => id),
		);
		const typeById = new Map(usable.map(({ id, type }) => [id, type]));
		return credentials.some(([slot, id]) => typeById.get(id) !== slot);
	}

	private async gatewayError(
		inode: INode,
		node: McpServerNodeTool,
		nodeType: INodeType,
	): Promise<string | null> {
		const managed = Object.entries(node.credentials ?? {}).filter(([, credential]) =>
			isGatewayManaged(credential),
		);
		if (managed.length === 0) return null;
		const availability = await this.aiGateway.isAvailable();
		if (!availability.available) return 'Gateway credits are not available on this instance.';
		const resolvedParameters =
			NodeHelpers.getNodeParameters(
				nodeType.description.properties,
				inode.parameters,
				true,
				false,
				inode,
				nodeType.description,
			) ?? inode.parameters;
		for (const [credentialType] of managed) {
			const eligibility = checkAiGatewayEligibility(
				inode,
				credentialType,
				availability.config,
				resolvedParameters,
			);
			if (!eligibility.eligible) {
				return `This node cannot use Gateway credits: ${eligibility.reason}.`;
			}
		}
		return null;
	}
}
