import { ModuleRegistry } from '@n8n/backend-common';
import { CredentialsFinderService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { CredentialsEntity, CredentialsRepository, Project, User } from '@n8n/db';
import type { INodeTypeDescription } from 'n8n-workflow';

import { Catalog } from '../../../catalog';
import { type Call, OperationError } from '../../../operation';
import { exploreExternal } from '../external';
import { nodeDiscovery } from '../index';

import { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { NodeResourceExplorerService } from '@/services/node-resource-explorer.service';
import { ProjectService } from '@/services/project.service.ee';

const sheets = {
	projectId: 'team',
	nodeId: 'n8n-nodes-base.googleSheets',
	parameterPath: 'documentId',
	credentialId: 'connection',
};
const slack = { ...sheets, nodeId: 'n8n-nodes-base.slack', parameterPath: 'channelId' };
const tabs = { ...sheets, parameterPath: 'sheetName', documentId: 'sheet_1' };
const tool = 'explore_external_node_resources';

function definition(
	input: typeof sheets,
	type: string,
	searchListMethod: string,
): INodeTypeDescription {
	return {
		name: input.nodeId,
		displayName: 'Service',
		description: 'Service',
		version: 4,
		group: ['output'],
		defaults: {},
		inputs: [],
		outputs: [],
		credentials: [{ name: type, required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: input.parameterPath,
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				modes: [
					{
						displayName: 'List',
						name: 'list',
						type: 'list',
						typeOptions: { searchListMethod },
					},
				],
			},
		],
	};
}

describe('External resource selection', () => {
	const catalog = new Catalog(nodeDiscovery());
	const call: Call = {
		user: new User(),
		ctx: {},
		scopes: [],
		editorScopes: ['credential:connect'],
		signal: new AbortController().signal,
	};
	const projects = mockInstance(ProjectService);
	const finder = mockInstance(CredentialsFinderService);
	const credentials = mockInstance(CredentialsRepository);
	const types = mockInstance(NodeTypes);
	const policies = mockInstance(PolicyEnforcementService);
	const explorer = mockInstance(NodeResourceExplorerService);
	mockInstance(ModuleRegistry);

	function setup(input: typeof sheets, type: string, method: string) {
		const credential = Object.assign(new CredentialsEntity(), {
			id: input.credentialId,
			name: 'Work',
			isResolvable: false,
			type,
		});
		credentials.findCredentialsUsableInProject.mockResolvedValue([credential]);
		finder.findCredentialForUser.mockResolvedValue(credential);
		types.getByNameAndVersion.mockReturnValue({ description: definition(input, type, method) });
	}

	beforeEach(() => {
		explorer.resolveParameterOptions.mockReset();
		projects.getProjectWithScope.mockResolvedValue(Object.assign(new Project(), { id: 'team' }));
		types.getSupportedVersions.mockReturnValue([4]);
		policies.evaluateWorkflowSave.mockResolvedValue({ violations: [] });
		setup(sheets, 'googleSheetsOAuth2Api', 'spreadSheetsSearch');
	});

	it.each([
		{ input: sheets, type: 'googleSheetsOAuth2Api', method: 'spreadSheetsSearch', value: 'doc_1' },
		{ input: tabs, type: 'googleApi', method: 'sheetsSearch', value: 'gid=0' },
		{ input: slack, type: 'slackApi', method: 'getChannels', value: 'C123456' },
	])('limits $method output to names and IDs', async ({ input, type, method, value }) => {
		setup(input, type, method);
		explorer.resolveParameterOptions.mockResolvedValue({
			ok: true,
			kind: 'resourceLocator',
			methodName: method,
			parameterPath: input.parameterPath,
			paginationToken: 'private',
			results: [
				{ name: 'Work', value, url: 'private', parameterValue: { hidden: 'private' } },
				{ name: 'Skip', value: 'https://example.invalid', parameterValue: 'private' },
			],
		});
		const result = await exploreExternal.invoke(call, input);
		expect(result).toEqual({ options: [{ name: 'Work', value }], truncated: true });
		expect(explorer.resolveParameterOptions).toHaveBeenCalledWith(
			call.user,
			expect.objectContaining({
				projectId: input.projectId,
				nodeType: input.nodeId,
				parameterPath: input.parameterPath,
				credentialId: input.credentialId,
				credentialType: type,
			}),
		);
	});

	it('does not use a data table or workflow grant to read provider resources', async () => {
		const limited: Call = {
			...call,
			scopes: ['dataTable:list', 'workflow:create', 'credential:list'],
			editorScopes: [],
		};
		await expect(catalog.execute(limited, tool, sheets)).rejects.toThrow(OperationError);
		expect(explorer.resolveParameterOptions).not.toHaveBeenCalled();
	});

	it.each([
		{ ...sheets, methodName: 'unknown' },
		{ ...sheets, nodeParameters: { url: 'https://example.invalid' } },
		{ ...tabs, documentId: 'https://example.invalid' },
		{ ...slack, parameterPath: 'userId' },
	])('rejects unsupported request %j before lookup', async (input) => {
		await expect(exploreExternal.invoke(call, input)).rejects.toThrow(OperationError);
		expect(explorer.resolveParameterOptions).not.toHaveBeenCalled();
	});

	it.each(['project', 'sharing', 'use', 'method', 'type', 'policy'])(
		'requires %s access',
		async (reason) => {
			if (reason === 'project') projects.getProjectWithScope.mockResolvedValue(null);
			if (reason === 'sharing') credentials.findCredentialsUsableInProject.mockResolvedValue([]);
			if (reason === 'use') finder.findCredentialForUser.mockResolvedValue(null);
			if (reason === 'method') setup(sheets, 'googleSheetsOAuth2Api', 'other');
			if (reason === 'type') setup(sheets, 'slackApi', 'spreadSheetsSearch');
			if (reason === 'policy') {
				policies.evaluateWorkflowSave.mockResolvedValue({
					violations: [
						{ kind: 'credential-type-unavailable', checkId: 'rule', message: 'private' },
					],
				});
			}
			await expect(exploreExternal.invoke(call, sheets)).rejects.toThrow(OperationError);
			expect(explorer.resolveParameterOptions).not.toHaveBeenCalled();
		},
	);

	it('does not use a connection that requires a request-bound user', async () => {
		finder.findCredentialForUser.mockResolvedValue(
			Object.assign(new CredentialsEntity(), {
				id: sheets.credentialId,
				type: 'googleSheetsOAuth2Api',
				isResolvable: true,
			}),
		);
		await expect(exploreExternal.invoke(call, sheets)).rejects.toThrow(OperationError);
		expect(explorer.resolveParameterOptions).not.toHaveBeenCalled();
	});

	it('does not forward provider errors', async () => {
		explorer.resolveParameterOptions.mockResolvedValue({
			ok: false,
			code: 'lookup_failed',
			message: 'private',
		});
		await expect(exploreExternal.invoke(call, sheets)).rejects.toThrow(
			'Cannot load resource options.',
		);
	});
});
