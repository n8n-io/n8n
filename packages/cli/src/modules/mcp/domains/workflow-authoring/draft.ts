import { CreateWorkflowPublicDto } from '@n8n/api-types';
import { Container } from '@n8n/di';
import { isPlaceholderString } from '@n8n/utils/placeholder';
import {
	type CollectedValidationIssue,
	parseWorkflowCodeToBuilder,
	validateWorkflowBuilder,
} from '@n8n/workflow-sdk';
import {
	type INode,
	type INodeParameterResourceLocator,
	isResourceLocatorValue,
	NodeHelpers,
} from 'n8n-workflow';

import { OperationError } from '../../operation';

import { NodeTypes } from '@/node-types';
import { createWorkflowEntityFromPayload } from '@/workflows/workflow-entity-mapper';

function parse(code: string) {
	try {
		const builder = parseWorkflowCodeToBuilder(code);
		const { blocking, informational } = validateWorkflowBuilder(builder, {
			nodeTypesProvider: Container.get(NodeTypes),
			source: code,
			lint: true,
		});
		return { workflow: builder.toJSON({ tidyUp: true }), blocking, informational };
	} catch (error) {
		if (!(error instanceof SyntaxError)) {
			throw new OperationError(
				'Check each node type and version against the installed node definitions.',
			);
		}
		// The parser includes source excerpts. Only return the line number.
		const line = /^> (\d+) \|/m.exec(error.message)?.[1];
		throw new OperationError(
			`Invalid SDK code${line ? ` at line ${line}` : ''}. Use const declarations and export default workflow('id', 'Name').add(start). See get_workflow_sdk_reference.`,
		);
	}
}

const repairs: Record<string, string> = {
	NO_NODES: 'Add a trigger with .add(start).',
	PLAIN_GENERIC_AUTH:
		'Use httpTemplatedCustomAuth for new HTTP credentials or reuse an existing credential.',
	HARDCODED_CREDENTIALS: 'Use newCredential() instead of a literal secret.',
	UNKNOWN_NODE_VERSION: 'Use a version from the installed node definition.',
	INVALID_EXPRESSION: "Use expr('{{ $json.field }}') for values that change at runtime.",
	DISCONNECTED_NODE: 'Connect the node to its input with .to(node).',
};

function hint({ code, line }: CollectedValidationIssue) {
	const location = line ? ` at line ${line}` : '';
	const action =
		repairs[code] ?? 'Check the node definition and wiring in get_workflow_sdk_reference.';
	return `${code}${location}. ${action}`;
}

function* pendingLocators(
	value: unknown,
	field = '',
): Generator<{ field: string; locator: INodeParameterResourceLocator }> {
	if (!value || typeof value !== 'object') return;
	if (isResourceLocatorValue(value) && value.__rl) {
		// The SDK already clears placeholders in list mode.
		if (isPlaceholderString(value.value) || (value.mode === 'list' && value.value === '')) {
			yield { field, locator: value };
		}
		return;
	}
	for (const [key, child] of Object.entries(value)) {
		const path = Array.isArray(value) ? `${field}[${key}]` : field ? `${field}.${key}` : key;
		yield* pendingLocators(child, path);
	}
}

function pendingSelections(node: INode) {
	const warnings: string[] = [];
	const pending = [...pendingLocators(node.parameters)];
	if (!pending.length) return warnings;
	const { description } = Container.get(NodeTypes).getByNameAndVersion(node.type, node.typeVersion);
	// Defaults select the displayed variant. Do not add them to the saved parameters.
	const defaults = NodeHelpers.getNodeParameters(
		description.properties,
		node.parameters,
		true,
		true,
		node,
		description,
		{ onlySimpleTypes: true },
	);
	const values = { ...defaults, ...node.parameters };
	for (const { field, locator } of pending) {
		const property = NodeHelpers.findDisplayedProperty(
			field,
			description.properties,
			values,
			node,
			description,
		);
		if (!property || !('type' in property) || property.type !== 'resourceLocator') continue;
		if (!property.modes?.some((mode) => mode.name === 'list' && mode.type === 'list')) continue;
		if (isPlaceholderString(locator.value)) {
			locator.mode = 'list';
			locator.value = '';
			delete locator.__regex;
		}
		warnings.push(`Setup required: ${node.name} → ${field}. Select a resource before running.`);
	}
	return warnings;
}

export function draft(code: string, description?: string) {
	const { workflow, blocking, informational } = parse(code);
	if (blocking.length) throw new OperationError(blocking.slice(0, 5).map(hint).join(' '));
	const { name, nodes, connections, settings, nodeGroups, pinData } = workflow;
	if (typeof name !== 'string' || !name.trim() || name.length > 128) {
		throw new OperationError('Use a workflow name of 1 to 128 characters.');
	}
	if (
		settings &&
		['redactionPolicy', 'redactCallerExecutions', 'availableInMCP'].some((key) =>
			Object.hasOwn(settings, key),
		)
	) {
		throw new OperationError(
			'Remove redaction and MCP exposure settings. Configure them in the editor.',
		);
	}
	const payload = CreateWorkflowPublicDto.safeParse({
		name,
		nodes,
		connections,
		settings,
		nodeGroups,
		pinData,
		description,
	});
	if (!payload.success) throw new OperationError('Check the workflow name, nodes and settings.');
	const entity = createWorkflowEntityFromPayload(payload.data);
	return {
		entity,
		warnings: [...entity.nodes.flatMap(pendingSelections), ...informational.slice(0, 10).map(hint)],
	};
}
