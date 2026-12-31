import {
	isAgentToolNodeType,
	isMcpServerNodeToolUrlExpression,
	isMcpServerNodeToolVariableRoute,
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
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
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
	validateNodeCredentials,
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

type ReadyNode = { ok: true; parameters: INodeParameters; name: string; type: INodeType };

type PreparedNode = ReadyNode | { ok: false; message: string };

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

function withDefaults(inode: INode, nodeType: INodeType): INodeParameters {
	return (
		NodeHelpers.getNodeParameters(
			nodeType.description.properties,
			inode.parameters,
			true,
			false,
			inode,
			nodeType.description,
		) ?? inode.parameters
	);
}

function lacksRequiredCredential(inode: INode, nodeType: INodeType): boolean {
	const node = { ...inode, parameters: withDefaults(inode, nodeType) };
	return validateNodeCredentials(node, nodeType).length > 0;
}

function declaredInput(schema: WorkflowToolInputSchema, input: IDataObject): CallInput {
	const missing = (schema.required ?? []).filter((key) => !(key in input));
	if (missing.length > 0) return { ok: false, message: `Missing input: ${missing.join(', ')}` };
	if (schema.additionalProperties !== false) return { ok: true, input };
	const declared = schema.properties ?? {};
	return {
		ok: true,
		input: Object.fromEntries(
			Object.entries(input).filter(([key]) => Object.hasOwn(declared, key)),
		),
	};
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
	const [
		{ createZodSchemaFromArgs, extractFromAIParameters },
		{ isZodSchema, toolSchemaToJsonSchema, zodToJsonSchema },
	] = await Promise.all([
		import('@n8n/ai-utilities/fromai-helpers'),
		import('@n8n/ai-utilities/json-schema'),
	]);
	return {
		createZodSchemaFromArgs,
		extractFromAIParameters,
		isZodSchema,
		toolSchemaToJsonSchema,
		zodToJsonSchema,
	};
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
			return { ok: false, message: getErrorMessage(error) };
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
		const violation = await this.policyViolation(projectId, inode);
		if (violation) return { ok: false, message: violation };

		const gatewayError = await this.gatewayError(inode, node, prepared.type);
		if (gatewayError) return { ok: false, message: gatewayError };

		return { ok: true, description: nodeToolDescription(inode, prepared.type) };
	}

	async unavailableReason(
		projectId: string,
		node: McpServerNodeTool,
	): Promise<NodeToolRefusal | null> {
		const prepared = await this.prepare(node);
		if (!prepared.ok) return 'node_unavailable';
		const inode = this.toNode(node, prepared.name, prepared.parameters);
		const [missingCredential, violation] = await Promise.all([
			this.missingProjectCredential(projectId, node),
			this.policyViolation(projectId, inode),
		]);
		if (missingCredential || lacksRequiredCredential(inode, prepared.type)) {
			return 'credential_unavailable';
		}
		return violation ? 'node_unavailable' : null;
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
			return await this.supplyDataSchema(projectId, node, prepared);
		} catch (error) {
			this.logger.warn('The input schema of a node tool failed', {
				nodeType: node.nodeType,
				error: getErrorMessage(error),
			});
			return ANY_INPUT;
		}
	}

	async run(
		projectId: string,
		node: McpServerNodeTool,
		input: Record<string, unknown>,
		{ waitMs, collectTrace }: NodeToolRunOptions,
	): Promise<NodeToolRunResult> {
		const prepared = await this.prepare(node);
		if (!prepared.ok) return { status: 'refused', reason: 'node_unavailable' };
		if (
			lacksRequiredCredential(
				this.toNode(node, prepared.name, prepared.parameters),
				prepared.type,
			) ||
			(await this.missingProjectCredential(projectId, node))
		) {
			return { status: 'refused', reason: 'credential_unavailable' };
		}
		const callInput = await this.callInput(projectId, node, prepared, input);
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
					error: getErrorMessage(error),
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
		if (!collectTrace || !('finished' in result)) return result;
		return { ...result, nodeAction: this.nodeAction(node, prepared) };
	}

	private async callInput(
		projectId: string,
		node: McpServerNodeTool,
		prepared: ReadyNode,
		input: Record<string, unknown>,
	): Promise<CallInput> {
		const { createZodSchemaFromArgs, extractFromAIParameters } = await fromAiHelpers();
		const args = extractFromAIParameters(prepared.parameters);
		if (args.length > 0) {
			const parsed = createZodSchemaFromArgs(args).safeParse(input);
			if (!parsed.success) {
				// Same format as `formatAgentConfigZodError`, which takes zod 4 errors only.
				const message = parsed.error.issues
					.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
					.join('; ');
				return { ok: false, message };
			}
			return { ok: true, input: isDataObject(parsed.data) ? parsed.data : {} };
		}
		if (typeof prepared.type.supplyData === 'function') {
			const schema = await this.supplyDataSchema(projectId, node, prepared).catch(() => ANY_INPUT);
			return declaredInput(schema, isDataObject(input) ? input : {});
		}
		return { ok: true, input: {} };
	}

	private async supplyDataSchema(
		projectId: string,
		node: McpServerNodeTool,
		prepared: ReadyNode,
	): Promise<WorkflowToolInputSchema> {
		const { isZodSchema, toolSchemaToJsonSchema, zodToJsonSchema } = await fromAiHelpers();
		const { executor } = await nodeExecution();
		const introspected = await executor.introspectSupplyDataToolSchema({
			projectId,
			nodeType: prepared.name,
			nodeTypeVersion: node.nodeTypeVersion,
			nodeParameters: prepared.parameters,
			credentials: toExecutorCredentials(node) ?? null,
		});
		const jsonSchema = isZodSchema(introspected)
			? toolSchemaToJsonSchema(introspected)
			: zodToJsonSchema(introspected);
		return toInputSchema(jsonSchema) ?? stringInput(prepared.type.description.description);
	}

	private async policyViolation(projectId: string, inode: INode): Promise<string | null> {
		const decision = await this.policyEnforcement.evaluateWorkflowStart({
			workflow: { id: null, name: inode.name, nodes: [inode], artifactKind: 'agent' },
			projectId,
		});
		return decision.violations[0]?.message ?? null;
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
		if (
			isMcpServerNodeToolUrlExpression(node.nodeType, parameters.url) ||
			isMcpServerNodeToolUrlExpression(node.nodeType, parameters.baseUrl)
		) {
			return { ok: false, message: 'The URL of an HTTP Request tool must be a fixed value.' };
		}
		if (isMcpServerNodeToolVariableRoute(node.nodeType, parameters.options)) {
			return {
				ok: false,
				message:
					'The proxy of an HTTP Request tool must be a fixed value, and its pagination cannot take the next URL from the response.',
			};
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
		const { description } = type;
		const hasInputs = !Array.isArray(description.inputs) || description.inputs.length > 0;
		if (
			!isUsableAsAgentTool(description) ||
			description.group.includes('trigger') ||
			description.hidden ||
			hasInputs
		) {
			return refused;
		}
		try {
			this.deprecatedNodes.validateAgentTool(this.toNode(node, name, parameters));
		} catch {
			return refused;
		}
		return { ok: true, parameters, name, type };
	}

	/** The builder does not store a parameter that has its default value. */
	private nodeAction(node: McpServerNodeTool, { name, parameters, type }: ReadyNode) {
		const { resource, operation } = withDefaults(this.toNode(node, name, parameters), type);
		// An expression can hold data of the customer.
		const isFixed = (value: unknown): value is string =>
			typeof value === 'string' && !value.startsWith('=');
		return {
			...(isFixed(resource) && { resource }),
			...(isFixed(operation) && { operation }),
		};
	}

	private async missingProjectCredential(
		projectId: string,
		node: McpServerNodeTool,
	): Promise<boolean> {
		const credentials = storedCredentials(node);
		if (credentials.length === 0) return false;
		const ids = credentials.map(([, id]) => id);
		const [usable, resolvable] = await Promise.all([
			this.credentialsRepository.findCredentialsUsableInProject(projectId, ids),
			this.credentialsRepository.hasResolvableCredential(ids),
		]);
		if (resolvable) return true;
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
		const resolvedParameters = withDefaults(inode, nodeType);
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
