import type { McpServerNodeTool } from '@n8n/api-types';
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

const NO_INPUT: WorkflowToolInputSchema = {
	type: 'object',
	properties: {},
	additionalProperties: false,
};

const ANY_INPUT: WorkflowToolInputSchema = { type: 'object', additionalProperties: true };

const NODE_FAILURE_MESSAGE = 'The node of this tool failed.';

type NodeToolCredential = NonNullable<McpServerNodeTool['credentials']>[string];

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

function storedCredentialIds(node: McpServerNodeTool): string[] {
	return Object.values(node.credentials ?? {}).flatMap((credential) =>
		credential.id && !isGatewayManaged(credential) ? [credential.id] : [],
	);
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
	const {
		EphemeralNodeExecutor,
		isAgentProviderNode,
		isUsableAsAgentTool,
		AGENT_TOOL_NODE_DENYLIST,
	} = await import('@/node-execution/ephemeral-node-executor.js');
	const { resolveToolNodeType } = await import('@/node-execution/resolve-tool-node-type.js');
	return {
		executor: Container.get(EphemeralNodeExecutor),
		isAgentProviderNode,
		isUsableAsAgentTool,
		denylist: AGENT_TOOL_NODE_DENYLIST,
		resolveToolNodeType,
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
	) {
		super();
	}

	async check(user: User, projectId: string, node: McpServerNodeTool): Promise<NodeToolCheck> {
		const parameters = parametersOf(node);
		if (!parameters) return { ok: false, message: 'The node has invalid parameters.' };
		const toolRef = { type: 'node' as const, name: node.name, node };
		const {
			findHttpRequestToolUrlFromAiViolations,
			validateNodeToolConfigs,
			validateNodeToolExpressions,
		} = await import('@/modules/agents/utils/node-tool-validation.js');
		try {
			validateNodeToolExpressions([toolRef]);
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
		if (findHttpRequestToolUrlFromAiViolations([toolRef]).length > 0) {
			return {
				ok: false,
				message: 'The URL of an HTTP Request tool cannot be defined by the model.',
			};
		}
		const configError = await validateNodeToolConfigs([toolRef]);
		if (configError) return { ok: false, message: configError };

		const resolved = await this.usableNodeType(node);
		if (!resolved) return { ok: false, message: `The node "${node.nodeType}" cannot be a tool.` };

		for (const id of storedCredentialIds(node)) {
			if (!(await findUsableMcpCredential(this.credentialsFinder, id, user))) {
				return { ok: false, message: `Credential "${id}" is missing or inaccessible.` };
			}
		}
		if (await this.missingProjectCredential(projectId, node)) {
			return { ok: false, message: 'A credential of the node is not available in the project.' };
		}

		const inode = this.toNode(node, resolved.name, parameters);
		const decision = await this.policyEnforcement.evaluateWorkflowStart({
			workflow: { id: null, name: node.name, nodes: [inode], artifactKind: 'agent' },
			projectId,
		});
		if (decision.violations.length > 0) {
			return { ok: false, message: decision.violations[0].message };
		}

		const gatewayError = await this.gatewayError(inode, node);
		if (gatewayError) return { ok: false, message: gatewayError };

		return { ok: true, description: nodeToolDescription(inode, resolved.type) };
	}

	async unavailableReason(
		projectId: string,
		node: McpServerNodeTool,
	): Promise<NodeToolRefusal | null> {
		if (!parametersOf(node) || !(await this.usableNodeType(node))) return 'node_unavailable';
		return (await this.missingProjectCredential(projectId, node)) ? 'credential_unavailable' : null;
	}

	async inputSchema(projectId: string, node: McpServerNodeTool): Promise<WorkflowToolInputSchema> {
		try {
			const { createZodSchemaFromArgs, extractFromAIParameters } = await import(
				'@n8n/ai-utilities/fromai-helpers'
			);
			const { zodToJsonSchema } = await import('@n8n/ai-utilities/json-schema');
			const parameters = parametersOf(node);
			if (!parameters) return ANY_INPUT;
			const args = extractFromAIParameters(parameters);
			if (args.length > 0) {
				return toInputSchema(zodToJsonSchema(createZodSchemaFromArgs(args))) ?? ANY_INPUT;
			}
			const resolved = await this.usableNodeType(node);
			if (!resolved || typeof resolved.type.supplyData !== 'function') return NO_INPUT;
			const { executor } = await nodeExecution();
			const introspected = await executor.introspectSupplyDataToolSchema({
				projectId,
				nodeType: resolved.name,
				nodeTypeVersion: node.nodeTypeVersion,
				nodeParameters: parameters,
				credentials: toExecutorCredentials(node) ?? null,
			});
			return (
				toInputSchema(zodToJsonSchema(introspected)) ??
				stringInput(resolved.type.description.description)
			);
		} catch (error) {
			this.logger.warn('The input schema of a node tool failed', {
				nodeType: node.nodeType,
				error: error instanceof Error ? error.message : String(error),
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
		const parameters = parametersOf(node);
		const resolved = parameters && (await this.usableNodeType(node));
		if (!parameters || !resolved) return { status: 'refused', reason: 'node_unavailable' };
		const { executor } = await nodeExecution();
		const execution = executor.executeInline({
			nodeType: resolved.name,
			nodeTypeVersion: node.nodeTypeVersion,
			nodeParameters: parameters,
			credentialDetails: toExecutorCredentials(node),
			inputData: [{ json: isDataObject(input) ? input : {} }],
			projectId,
		});
		const finished = execution.then(
			() => undefined,
			() => undefined,
		);
		const outcome = execution.then(
			(result): NodeToolRunResult =>
				result.status === 'success'
					? { status: 'success', output: result.data.map((item) => item.json), finished }
					: { status: 'error', message: result.error ?? NODE_FAILURE_MESSAGE, finished },
			(error: unknown): NodeToolRunResult => {
				if (error instanceof UserError) {
					return { status: 'refused', reason: 'credential_unavailable' };
				}
				this.logger.error('A node tool of a custom MCP server failed', {
					nodeType: node.nodeType,
					error: error instanceof Error ? error.message : String(error),
				});
				return { status: 'error', message: NODE_FAILURE_MESSAGE, finished };
			},
		);
		const timer = new AbortController();
		const waited = sleep(waitMs, undefined, { signal: timer.signal }).then(
			(): NodeToolRunResult => ({ status: 'running', finished }),
			(): NodeToolRunResult => ({ status: 'running', finished }),
		);
		const result = await Promise.race([outcome, waited]);
		timer.abort();
		return result;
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

	private async usableNodeType(
		node: McpServerNodeTool,
	): Promise<{ name: string; type: INodeType } | null> {
		const { isAgentProviderNode, isUsableAsAgentTool, denylist, resolveToolNodeType } =
			await nodeExecution();
		const name = resolveToolNodeType(node.nodeType, node.nodeTypeVersion);
		let nodeType: INodeType;
		try {
			nodeType = this.nodeTypes.getByNameAndVersion(name, node.nodeTypeVersion);
		} catch {
			return null;
		}
		const baseName = name.replace(/(Hitl)?Tool$/, '');
		if (denylist.has(baseName)) return null;
		if (!isUsableAsAgentTool(nodeType.description) && !isAgentProviderNode(name)) return null;
		if (nodeType.description.group.includes('trigger')) return null;
		return { name, type: nodeType };
	}

	private async missingProjectCredential(
		projectId: string,
		node: McpServerNodeTool,
	): Promise<boolean> {
		const ids = storedCredentialIds(node);
		if (ids.length === 0) return false;
		const usable = await this.credentialsRepository.findCredentialsUsableInProject(projectId, ids);
		return new Set(usable.map(({ id }) => id)).size < new Set(ids).size;
	}

	private async gatewayError(inode: INode, node: McpServerNodeTool): Promise<string | null> {
		const managed = Object.entries(node.credentials ?? {}).filter(([, credential]) =>
			isGatewayManaged(credential),
		);
		if (managed.length === 0) return null;
		const availability = await this.aiGateway.isAvailable();
		if (!availability.available) return 'Gateway credits are not available on this instance.';
		for (const [credentialType] of managed) {
			const eligibility = checkAiGatewayEligibility(inode, credentialType, availability.config);
			if (!eligibility.eligible) {
				return `This node cannot use Gateway credits: ${eligibility.reason}.`;
			}
		}
		return null;
	}
}
