import { ModuleRegistry } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { INodeParameters, INodeProperties } from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';
import { z } from 'zod';

import { operation, OperationError } from '../../operation';

import { getModuleDisabledNodeTypes } from '@/node-catalog/module-gated-node-types';

import { credentialRestrictions, draftNode, projectFor, restrictedNodes } from './access';

const read = {
	direct: true,
	risk: 'read',
	scope: { anyOf: ['workflow:read', 'workflow:create', 'workflow:update'] },
} as const;
export const projectId = z
	.string()
	.trim()
	.min(1)
	.max(128)
	.optional()
	.describe('Defaults to your personal project.');
const token = z.string().trim().min(1).max(256);
const version = z.number().positive().optional();
const request = z.strictObject({
	nodeId: token,
	version,
	resource: token.optional(),
	operation: token.optional(),
	mode: token.optional(),
});

async function installedCatalog() {
	const { NodeCatalogService } = await import('@/node-catalog/node-catalog.service.js');
	const catalog = Container.get(NodeCatalogService);
	await catalog.initialize();
	return catalog;
}

export const search = operation({
	...read,
	name: 'search_nodes',
	description: 'Find installed node IDs and versions by name or task. Check restricted before use.',
	input: z.strictObject({ query: token, projectId, limit: z.int().min(1).max(20).default(8) }),
	run: async (call, input) => {
		const project = await projectFor(call, input.projectId);
		const parser = (await installedCatalog()).getNodeTypeParser();
		const disabled = getModuleDisabledNodeTypes(Container.get(ModuleRegistry));
		const matches = parser.searchNodeTypes(
			input.query,
			input.limit,
			(id) => !disabled.includes(id),
		);
		const restricted = await restrictedNodes(
			project,
			matches.map((item) => draftNode(item.id, item.version)),
		);
		return {
			nodes: matches.map(({ id, version, displayName, description, isTrigger }) => ({
				nodeId: id,
				version,
				displayName,
				description: description.slice(0, 240),
				isTrigger,
				restricted: restricted.has(id),
			})),
		};
	},
});

export async function resolveNode(nodeId: string, requested?: number) {
	const { NodeTypes } = await import('@/node-types.js');
	const { getDefaultNodeVersion } = await import('@n8n/ai-utilities/node-catalog');
	const types = Container.get(NodeTypes);
	const versions = types.getSupportedVersions(nodeId);
	if (
		!versions?.length ||
		getModuleDisabledNodeTypes(Container.get(ModuleRegistry)).includes(nodeId)
	) {
		throw new OperationError('Node type not available. Use search_nodes.');
	}
	if (requested !== undefined && !versions.includes(requested)) {
		throw new OperationError('Node version not installed.');
	}
	const { description } = types.getByNameAndVersion(nodeId, requested);
	const resolved = requested ?? getDefaultNodeVersion(description);
	return { description, node: draftNode(nodeId, resolved), versions };
}

function choices(property: INodeProperties) {
	if (property.type !== 'options' && property.type !== 'multiOptions') return undefined;
	return property.options?.flatMap((option) => ('value' in option ? [option.value] : []));
}

async function describe(project: string, input: z.output<typeof request>) {
	const { nodeId, version: requested, ...selectors } = input;
	const { description, node, versions } = await resolveNode(nodeId, requested);
	const values =
		NodeHelpers.getNodeParameters(
			description.properties,
			selectors,
			true,
			false,
			node,
			description,
		) ?? {};
	const visible = description.properties.filter(
		(property) =>
			!['notice', 'hidden', 'button'].includes(property.type) &&
			NodeHelpers.displayParameter(values, property, node, description),
	);
	for (const [name, value] of Object.entries(selectors)) {
		const property = visible.find((item) => item.name === name);
		if (!property || choices(property)?.includes(value) === false) {
			throw new OperationError(
				'Unsupported resource, operation or mode. Omit the selector to see choices.',
			);
		}
	}
	const slots = description.credentials ?? [];
	const restrictions = await credentialRestrictions(
		project,
		slots.map(({ name }) => name),
	);
	return {
		nodeId,
		version: node.typeVersion,
		versions,
		deprecated: description.hidden || description.deprecated || undefined,
		credentials: slots.map((slot, index) => ({
			type: slot.name,
			required: Boolean(
				slot.required && NodeHelpers.displayParameter(values, slot, node, description),
			),
			restricted: Boolean(restrictions[index]),
		})),
		parameters: visible.map((property) => ({
			name: property.name,
			type: property.type,
			required: property.required || undefined,
			options: choices(property)?.slice(0, 60),
			modes: property.modes?.map(({ name }) => name),
			fields:
				property.type === 'collection' || property.type === 'fixedCollection'
					? property.options?.map(({ name }) => name)
					: undefined,
		})),
	};
}

export const getTypes = operation({
	...read,
	name: 'get_node_types',
	description:
		'Inspect installed node versions, parameters and credential types. Omit selectors for defaults. Set resource, operation or mode for specific parameters.',
	input: z.strictObject({ projectId, nodes: z.array(request).min(1).max(5) }),
	run: async (call, input) => {
		const project = await projectFor(call, input.projectId);
		const nodes = await Promise.all(input.nodes.map(async (item) => await describe(project, item)));
		const restricted = await restrictedNodes(
			project,
			nodes.map((item) => draftNode(item.nodeId, item.version)),
		);
		return { nodes: nodes.map((item) => ({ ...item, restricted: restricted.has(item.nodeId) })) };
	},
});

// An installed node can have no generated SDK schema. Still check static option values.
function invalidChoice(property: INodeProperties, value: unknown) {
	if (value === undefined || property.type !== 'options') return false;
	if (typeof value === 'string' && value.startsWith('=') && !property.noDataExpression) {
		return false;
	}
	const options = choices(property);
	return Boolean(options?.length && !options.some((option) => option === value));
}

export const validate = operation({
	...read,
	name: 'validate_node_config',
	description:
		'Check parameters against the installed node and its SDK schema when available. Does not run the node or test credentials.',
	input: z.strictObject({
		projectId,
		nodeId: token,
		version,
		parameters: z.record(z.string(), z.unknown()),
	}),
	run: async (call, input) => {
		const project = await projectFor(call, input.projectId);
		await installedCatalog();
		const { description, node } = await resolveNode(input.nodeId, input.version);
		const { validateNodeConfig } = await import('@n8n/workflow-sdk');
		const result = validateNodeConfig(node.type, node.typeVersion, {
			parameters: input.parameters,
		});
		node.parameters =
			NodeHelpers.getNodeParameters(
				description.properties,
				input.parameters as INodeParameters,
				true,
				false,
				node,
				description,
			) ?? {};
		const issues = NodeHelpers.getNodeParametersIssues(description.properties, node, description);
		// SDK errors can contain supplied values and arbitrary paths. Only return declared names.
		const names = new Set(Object.keys(issues?.parameters ?? {}));
		for (const { path } of result.errors) {
			names.add(path.replace(/^parameters\./, '').split('.')[0]);
		}
		const declared = new Set(description.properties.map(({ name }) => name));
		const unknownCount = Object.keys(input.parameters).filter((key) => !declared.has(key)).length;
		for (const property of description.properties) {
			if (
				invalidChoice(property, input.parameters[property.name]) &&
				NodeHelpers.displayParameter(node.parameters, property, node, description)
			) {
				names.add(property.name);
			}
		}
		const restricted = (await restrictedNodes(project, [node])).size > 0;
		return {
			valid: !restricted && !issues && result.valid && names.size === 0 && unknownCount === 0,
			restricted,
			invalidParameters: [...names].filter((name) => declared.has(name)),
			unknownCount,
		};
	},
});
