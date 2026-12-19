import { ModuleRegistry } from '@n8n/backend-common';
import { CredentialsFinderService } from '@n8n/backend-services';
import { CredentialsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { type Operation, operation, OperationError } from '../../operation';

import { credentialRestrictions, projectFor, restrictedNodes } from './access';
import { exploreExternal } from './external';
import { getTypes, projectId, resolveNode, search, validate } from './nodes';

const listCredentials = operation({
	name: 'list_credentials',
	description:
		'Pick credentials for a workflow in a team or personal project. Returns IDs, names, types and restrictions only.',
	direct: true,
	risk: 'read',
	scope: { anyOf: ['credential:list', 'workflow:create'] },
	input: z.strictObject({
		projectId,
		type: z.string().trim().min(1).max(256).optional(),
		offset: z.int().nonnegative().default(0),
		limit: z.int().min(1).max(100).default(25),
	}),
	run: async (call, input) => {
		const picker = !call.scopes.includes('credential:list');
		const project = await projectFor(
			call,
			input.projectId,
			picker ? ['project:read', 'workflow:create'] : ['project:read'],
		);
		// Project sharing and the caller's own rights are separate checks. Do not load data.
		const candidates =
			await Container.get(CredentialsRepository).findCredentialsUsableInProject(project);
		const allowed = await Container.get(CredentialsFinderService).findCredentialIdsWithScopeForUser(
			candidates.map(({ id }) => id),
			call.user,
			['credential:read'],
			picker ? { excludeSeeOnlyRoles: true } : { visibilityOnly: true },
		);
		const matches = candidates
			.filter(({ id, type }) => allowed.has(id) && (!input.type || type === input.type))
			.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
		const end = input.offset + input.limit;
		const page = matches.slice(input.offset, end);
		const restrictions = await credentialRestrictions(
			project,
			page.map(({ type }) => type),
		);
		return {
			projectId: project,
			credentials: page.map(({ id, name, type }, index) => ({
				id,
				name,
				type,
				restricted: Boolean(restrictions[index]),
			})),
			total: matches.length,
			nextOffset: end < matches.length ? end : undefined,
		};
	},
});

// Only expose lookups with an explicit grant. Do not accept method names, routes or credentials.
const explore = operation({
	name: 'explore_node_resources',
	description:
		'Load dataTableId options for the Data table node in a project. No external connections.',
	direct: true,
	risk: 'read',
	scope: 'dataTable:list',
	enabled: () => Container.get(ModuleRegistry).isActive('data-table'),
	input: z.strictObject({
		projectId,
		nodeId: z.literal('n8n-nodes-base.dataTable'),
		version: z.number().positive().optional(),
		parameterPath: z.literal('dataTableId'),
		filter: z.string().trim().max(128).optional(),
		paginationToken: z
			.string()
			.regex(/^\d{1,9}$/)
			.optional(),
	}),
	run: async (call, input) => {
		const project = await projectFor(call, input.projectId, [
			'project:read',
			'dataTable:listProject',
		]);
		const { node, description } = await resolveNode(input.nodeId, input.version);
		if (description.deprecated || (await restrictedNodes(project, [node])).size > 0) {
			throw new OperationError('Node restricted.');
		}
		const { DynamicNodeParametersService } = await import(
			'@/services/dynamic-node-parameters.service.js'
		);
		const { getBase } = await import('@/workflow-execute-additional-data.js');
		const data = await getBase({ userId: call.user.id, projectId: project });
		data.dataTableProjectId = project;
		const result = await Container.get(DynamicNodeParametersService).getResourceLocatorResults(
			'tableSearch',
			'parameters.dataTableId',
			data,
			{ name: node.type, version: node.typeVersion },
			{},
			undefined,
			input.filter,
			input.paginationToken,
		);
		return {
			options: result.results.map(({ name, value }) => ({ name, value })),
			paginationToken: result.paginationToken,
		};
	},
});

export function nodeDiscovery(): Operation[] {
	return [search, getTypes, listCredentials, validate, explore, exploreExternal];
}
