import { extractFromAIParameters } from '@n8n/ai-utilities/fromai-helpers';
import type { AgentJsonToolConfig } from '@n8n/api-types';
import { extractFromAICalls, HTTP_REQUEST_NODE_TYPE, type INodeParameters } from 'n8n-workflow';

import {
	isUnsupportedEphemeralNodeOperation,
	unsupportedEphemeralNodeOperationMessage,
} from '@/node-execution/node-tool-operation-support';
import { resolveBuiltinNodeDefinitionDirs } from '@/utils/node-definition-dirs';

type NodeToolConfig = Extract<AgentJsonToolConfig, { type: 'node' }>;
const HTTP_REQUEST_TOOL_NODE_TYPE = `${HTTP_REQUEST_NODE_TYPE}Tool`;

export interface HttpRequestToolUrlFromAiViolation {
	toolIndex: number;
	toolName: string;
	path: `tools.${number}.node.nodeParameters.${'url' | 'baseUrl'}`;
}

function hasFromAiViolation(value: unknown): boolean {
	if (typeof value !== 'string') return false;

	try {
		return extractFromAICalls(value).length > 0;
	} catch {
		// A malformed $fromAI call is still unsafe in this field.
		return true;
	}
}

export function findHttpRequestToolUrlFromAiViolations(
	tools: AgentJsonToolConfig[] | undefined,
): HttpRequestToolUrlFromAiViolation[] {
	return (tools ?? []).flatMap((tool, toolIndex) => {
		if (
			tool.type !== 'node' ||
			(tool.node.nodeType !== HTTP_REQUEST_NODE_TYPE &&
				tool.node.nodeType !== HTTP_REQUEST_TOOL_NODE_TYPE)
		) {
			return [];
		}

		const violations: HttpRequestToolUrlFromAiViolation[] = [];

		for (const field of ['url', 'baseUrl'] as const) {
			if (hasFromAiViolation(tool.node.nodeParameters?.[field])) {
				violations.push({
					toolIndex,
					toolName: tool.name,
					path: `tools.${toolIndex}.node.nodeParameters.${field}` as const,
				});
			}
		}

		return violations;
	});
}

/**
 * Throws when a node tool's parameters contain a malformed `$fromAI`
 * expression.
 */
export function validateNodeToolExpressions(tools: AgentJsonToolConfig[] | undefined): void {
	for (const tool of tools ?? []) {
		if (tool.enabled === false || tool.type !== 'node') continue;

		extractFromAIParameters((tool.node.nodeParameters ?? {}) as INodeParameters);
	}
}

/**
 * Validate node tool configurations against their JSON-Schema definitions.
 * Returns a combined error message, or `null` when every tool is valid.
 */
export async function validateNodeToolConfigs(
	tools: AgentJsonToolConfig[] | undefined,
): Promise<string | null> {
	const nodeTools = (tools ?? []).filter(
		(t): t is NodeToolConfig => t.enabled !== false && t.type === 'node',
	);

	if (nodeTools.length === 0) return null;

	const { getSchemaBaseDirs, setSchemaBaseDirs, validateNodeConfig } = await import(
		'@n8n/workflow-sdk'
	);

	// setSchemaBaseDirs clears the SDK's module-global schema cache even when
	// the dirs are unchanged — and this now runs per item on the inline agent
	// execution path, so only (re)set on an actual change.
	const dirs = resolveBuiltinNodeDefinitionDirs();
	if (dirs.length > 0 && dirs.join('\n') !== getSchemaBaseDirs().join('\n')) {
		setSchemaBaseDirs(dirs);
	}

	const errors: string[] = [];

	for (const tool of nodeTools) {
		const nodeType: string = tool.node.nodeType;
		const nodeTypeVersion: number = tool.node.nodeTypeVersion;
		const nodeParameters = tool.node.nodeParameters ?? {};
		const operation = nodeParameters.operation;

		if (isUnsupportedEphemeralNodeOperation(operation)) {
			errors.push(
				`Node tool "${tool.name}" (${nodeType}@${nodeTypeVersion}): ${unsupportedEphemeralNodeOperationMessage(operation)}`,
			);
			continue;
		}

		const result = validateNodeConfig(
			nodeType,
			nodeTypeVersion,
			{ parameters: nodeParameters },
			{ isToolNode: true },
		);

		if (!result.valid) {
			const messages = result.errors
				.map((e: { path: string; message: string }) => e.message)
				.join('; ');
			errors.push(`Node tool "${tool.name}" (${nodeType}@${nodeTypeVersion}): ${messages}`);
		}
	}

	return errors.length > 0 ? errors.join('\n') : null;
}
