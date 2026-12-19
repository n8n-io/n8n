import { NodeTypeParser } from '@n8n/ai-utilities/node-catalog';
import { ModuleRegistry } from '@n8n/backend-common';
import {
	CredentialRestrictionsProviderProxy,
	CredentialsFinderService,
} from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { CredentialsRepository, Project, User } from '@n8n/db';
import type { INodeTypeDescription, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { Catalog } from '../../../catalog';
import { type Call, OperationError } from '../../../operation';
import { nodeDiscovery } from '../index';

import { NodeCatalogService } from '@/node-catalog/node-catalog.service';
import { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { DynamicNodeParametersService } from '@/services/dynamic-node-parameters.service';
import { ProjectService } from '@/services/project.service.ee';
import * as additional from '@/workflow-execute-additional-data';

const nodeId = 'example.contacts';
const description: INodeTypeDescription = {
	name: nodeId,
	displayName: 'Contacts',
	description: 'Manage contacts',
	version: [1, 1.1],
	group: ['output'],
	defaults: {},
	inputs: [],
	outputs: [],
	credentials: [{ name: 'contactsApi', required: true }],
	properties: [
		{
			name: 'resource',
			displayName: 'Resource',
			type: 'options',
			default: 'person',
			options: [{ name: 'Person', value: 'person' }],
		},
		{
			name: 'operation',
			displayName: 'Operation',
			type: 'options',
			default: 'get',
			displayOptions: { show: { resource: ['person'] } },
			options: [
				{ name: 'Get', value: 'get' },
				{ name: 'Create', value: 'create' },
			],
		},
		{
			name: 'email',
			displayName: 'Email',
			type: 'string',
			required: true,
			default: '',
			displayOptions: { show: { resource: ['person'], operation: ['create'] } },
		},
	],
};

describe('Node discovery', () => {
	const catalog = new Catalog(nodeDiscovery());
	const call: Call = {
		user: new User(),
		ctx: {},
		scopes: ['workflow:create'],
		signal: new AbortController().signal,
	};
	const projects = mockInstance(ProjectService);
	const policies = mockInstance(PolicyEnforcementService);
	const credentials = mockInstance(CredentialsRepository);
	const finder = mockInstance(CredentialsFinderService);
	const restrictions = mockInstance(CredentialRestrictionsProviderProxy);
	const types = mockInstance(NodeTypes);
	const nodes = mockInstance(NodeCatalogService);
	const registry = mockInstance(ModuleRegistry);
	Object.assign(registry, { settings: new Map() });

	beforeEach(() => {
		registry.isActive.mockImplementation((name) => name === 'data-table');
		projects.getPersonalProject.mockResolvedValue(Object.assign(new Project(), { id: 'personal' }));
		projects.getProjectWithScope.mockResolvedValue(Object.assign(new Project(), { id: 'team' }));
		policies.evaluateWorkflowSave.mockResolvedValue({ violations: [] });
		types.getSupportedVersions.mockReturnValue([1, 1.1]);
		types.getByNameAndVersion.mockReturnValue({ description });
		nodes.getNodeTypeParser.mockReturnValue(new NodeTypeParser([description]));
		restrictions.findRestrictions.mockImplementation(async (items) => items.map(() => null));
	});

	it('marks a restricted node without returning the policy rule', async () => {
		policies.evaluateWorkflowSave.mockResolvedValue({
			violations: [
				{
					subject: nodeId,
					subjectType: 'nodeType',
					kind: 'node-type-unavailable',
					checkId: 'rule',
					message: 'private',
				},
			],
		});
		const result = await catalog.execute(call, 'search_nodes', {
			query: 'Contacts',
			projectId: 'team',
		});
		expect(result).toMatchObject({ nodes: [{ nodeId, restricted: true }] });
		expect(JSON.stringify(result)).not.toContain('private');
	});

	it('selects the requested version and operation and identifies required fields', async () => {
		const requested = { nodeId, version: 1, resource: 'person', operation: 'create' };
		const result = await catalog.execute(call, 'get_node_types', {
			nodes: [requested, { ...requested, operation: 'get' }],
		});
		expect(result).toMatchObject({
			nodes: [
				{
					nodeId,
					version: 1,
					parameters: expect.arrayContaining([
						expect.objectContaining({ name: 'email', required: true }),
					]),
				},
				{ parameters: expect.not.arrayContaining([expect.objectContaining({ name: 'email' })]) },
			],
		});
	});

	it('does not fall back to the latest version', async () => {
		await expect(
			catalog.execute(call, 'get_node_types', { nodes: [{ nodeId, version: 3 }] }),
		).rejects.toThrow(OperationError);
	});

	it.each([
		['get', true],
		['unsupported', false],
	])('checks the operation %s even without an SDK schema', async (operation, valid) => {
		const result = await catalog.execute(call, 'validate_node_config', {
			nodeId,
			parameters: { resource: 'person', operation },
		});
		expect(result).toMatchObject({ valid });
	});

	it('reports missing parameters without returning supplied values', async () => {
		const result = await catalog.execute(call, 'validate_node_config', {
			nodeId,
			parameters: { resource: 'person', operation: 'create', note: 'private' },
		});
		expect(result).toMatchObject({ valid: false, invalidParameters: ['email'], unknownCount: 1 });
		expect(JSON.stringify(result)).not.toContain('private');
	});

	it.each([undefined, 'team'])(
		'lists only usable credential metadata for project %s',
		async (projectId) => {
			const entry = { id: '1', name: 'Work', type: 'contactsApi', data: 'private' };
			credentials.findCredentialsUsableInProject.mockResolvedValue([entry, { ...entry, id: '2' }]);
			finder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set(['1']));
			restrictions.findRestrictions.mockResolvedValue([
				{ reason: 'typeRestricted', restriction: { name: 'contactsApi', available: false } },
			]);
			const result = await catalog.execute(call, 'list_credentials', { projectId });
			expect(result).toMatchObject({
				projectId: projectId ?? 'personal',
				credentials: [{ id: '1', name: 'Work', type: 'contactsApi', restricted: true }],
				total: 1,
			});
			expect(JSON.stringify(result)).not.toContain('private');
		},
	);

	it('refuses inaccessible projects and unrelated grants', async () => {
		projects.getProjectWithScope.mockResolvedValue(null);
		await expect(
			catalog.execute(call, 'list_credentials', { projectId: 'unknown' }),
		).rejects.toThrow(OperationError);
		await expect(
			catalog.execute({ ...call, scopes: ['workflow:read'] }, 'list_credentials', {}),
		).rejects.toThrow(OperationError);
	});

	it('returns only the table locator label and ID', async () => {
		const service = mockInstance(DynamicNodeParametersService);
		vi.spyOn(additional, 'getBase').mockResolvedValue(mock<IWorkflowExecuteAdditionalData>());
		service.getResourceLocatorResults.mockResolvedValue({
			results: [{ name: 'Contacts', value: 'rows', url: 'private' }],
		});
		const result = await catalog.execute(
			{ ...call, scopes: ['dataTable:list'] },
			'explore_node_resources',
			{
				nodeId: 'n8n-nodes-base.dataTable',
				parameterPath: 'dataTableId',
				projectId: 'team',
			},
		);
		expect(result).toEqual({ options: [{ name: 'Contacts', value: 'rows' }] });
	});

	it('requires the table grant and project access to load table options', async () => {
		const input = {
			projectId: 'team',
			nodeId: 'n8n-nodes-base.dataTable',
			parameterPath: 'dataTableId',
		};
		await expect(catalog.execute(call, 'explore_node_resources', input)).rejects.toThrow(
			OperationError,
		);
		projects.getProjectWithScope.mockResolvedValue(null);
		await expect(
			catalog.execute({ ...call, scopes: ['dataTable:list'] }, 'explore_node_resources', input),
		).rejects.toThrow(OperationError);
	});
});
