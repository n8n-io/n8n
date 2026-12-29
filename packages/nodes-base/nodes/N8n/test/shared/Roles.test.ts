import type { ILoadOptionsFunctions, INode } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import {
	getAllRoles,
	getCustomRoles,
	getGlobalRoles,
	getProjectRoles,
	getReassignmentRoles,
	getRoleMappingRuleRoles,
	getRoleScopes,
} from '../../shared/Roles';

const role = (slug: string, displayName: string, licensed = true) => ({
	slug,
	displayName,
	description: null,
	licensed,
});

const loadOptionsContext = (parameters: Partial<Record<string, string>> = {}) => {
	const context = mockDeep<ILoadOptionsFunctions>();
	context.getCurrentNodeParameter.mockImplementation((name) => parameters[name]);
	context.getCredentials.mockResolvedValue({
		apiKey: 'test-api-key',
		baseUrl: 'http://localhost:5678/api/v1',
	});
	return context;
};

describe('getProjectRoles', () => {
	it('should list the licensed project roles that can be assigned, sorted by name', async () => {
		const context = loadOptionsContext();
		context.helpers.httpRequestWithAuthentication.mockResolvedValue({
			global: [role('global:member', 'Member')],
			project: [
				role('project:viewer', 'Project Viewer'),
				role('project:personalOwner', 'Project Owner'),
				role('project:chatUser', 'Project Chat User', false),
				role('project:admin', 'Project Admin'),
				{ ...role('auditor-1a2b', 'Auditor'), description: 'Reads all workflows' },
			],
		});

		const result = await getProjectRoles.call(context);

		const [, options] = context.helpers.httpRequestWithAuthentication.mock.calls[0];
		expect(options.method).toBe('GET');
		expect(String(options.url)).toBe('http://localhost:5678/api/v1/roles');
		expect(result).toEqual([
			{ name: 'Auditor', value: 'auditor-1a2b', description: 'Reads all workflows' },
			{ name: 'Project Admin', value: 'project:admin', description: undefined },
			{ name: 'Project Viewer', value: 'project:viewer', description: undefined },
		]);
	});

	it.each(['403', '404'])(
		'should list the system project roles when the roles request fails with %s',
		async (httpCode) => {
			const context = loadOptionsContext();
			context.helpers.httpRequestWithAuthentication.mockRejectedValue(
				new NodeApiError(mock<INode>(), {}, { httpCode }),
			);

			const result = await getProjectRoles.call(context);

			expect(result).toEqual([
				{
					name: 'Project Admin',
					value: 'project:admin',
					description: 'Full control of settings, members, workflows, credentials and executions',
				},
				{
					name: 'Project Editor',
					value: 'project:editor',
					description: 'Create, edit, and delete workflows, credentials, and executions',
				},
				{
					name: 'Project Viewer',
					value: 'project:viewer',
					description: 'Read-only access to workflows, credentials, and executions',
				},
			]);
		},
	);

	it('should throw the error of a roles request that fails with another status', async () => {
		const context = loadOptionsContext();
		const error = new NodeApiError(mock<INode>(), {}, { httpCode: '401' });
		context.helpers.httpRequestWithAuthentication.mockRejectedValue(error);

		await expect(getProjectRoles.call(context)).rejects.toBe(error);
	});
});

describe('getGlobalRoles', () => {
	it('should list the licensed global roles that can be assigned, sorted by name', async () => {
		const context = loadOptionsContext();
		context.helpers.httpRequestWithAuthentication.mockResolvedValue({
			global: [
				role('global:owner', 'Owner'),
				role('global:member', 'Member'),
				role('global:agent', 'Agent'),
				role('global:chatUser', 'Chat User', false),
				{ ...role('support-3c4d', 'Support'), description: 'Reads all users' },
			],
			project: [role('project:viewer', 'Project Viewer')],
		});

		const result = await getGlobalRoles.call(context);

		expect(result).toEqual([
			{ name: 'Member', value: 'global:member', description: undefined },
			{ name: 'Support', value: 'support-3c4d', description: 'Reads all users' },
		]);
	});

	it('should list the system global roles that can be assigned when the roles request fails with 403', async () => {
		const context = loadOptionsContext();
		context.helpers.httpRequestWithAuthentication.mockRejectedValue(
			new NodeApiError(mock<INode>(), {}, { httpCode: '403' }),
		);

		const result = await getGlobalRoles.call(context);

		expect(result.map(({ value }) => value)).toEqual([
			'global:admin',
			'global:chatUser',
			'global:member',
		]);
	});
});

describe('getReassignmentRoles', () => {
	it('should list the global roles that can be assigned, without the role to delete', async () => {
		const context = loadOptionsContext({ roleSlug: 'global:support-3c4d5e' });
		context.helpers.httpRequestWithAuthentication.mockResolvedValue({
			global: [
				role('global:owner', 'Owner'),
				role('global:member', 'Member'),
				role('global:support-3c4d5e', 'Support'),
				role('global:auditor-1a2b3c', 'Auditor'),
			],
			project: [role('project:viewer', 'Project Viewer')],
		});

		const result = await getReassignmentRoles.call(context);

		expect(result.map(({ value }) => value)).toEqual(['global:auditor-1a2b3c', 'global:member']);
	});
});

describe('getAllRoles', () => {
	it('should list all global roles and then all project roles, with the type in the name', async () => {
		const context = loadOptionsContext();
		context.helpers.httpRequestWithAuthentication.mockResolvedValue({
			global: [role('global:owner', 'Owner'), role('global:chatUser', 'Chat User', false)],
			project: [role('project:personalOwner', 'Project Owner')],
		});

		const result = await getAllRoles.call(context);

		expect(result).toEqual([
			{ name: 'Chat User (Global)', value: 'global:chatUser', description: undefined },
			{ name: 'Owner (Global)', value: 'global:owner', description: undefined },
			{ name: 'Project Owner (Project)', value: 'project:personalOwner', description: undefined },
		]);
	});

	it('should list the system roles when the roles request fails with 403', async () => {
		const context = loadOptionsContext();
		context.helpers.httpRequestWithAuthentication.mockRejectedValue(
			new NodeApiError(mock<INode>(), {}, { httpCode: '403' }),
		);

		const result = await getAllRoles.call(context);

		expect(result.map(({ value }) => value)).toEqual([
			'global:admin',
			'global:agent',
			'global:chatUser',
			'global:member',
			'global:owner',
			'project:admin',
			'project:chatUser',
			'project:editor',
			'project:personalOwner',
			'project:viewer',
		]);
	});

	it('should throw the error of a roles request that fails with another status', async () => {
		const context = loadOptionsContext();
		const error = new NodeApiError(mock<INode>(), {}, { httpCode: '401' });
		context.helpers.httpRequestWithAuthentication.mockRejectedValue(error);

		await expect(getAllRoles.call(context)).rejects.toBe(error);
	});
});

describe('getCustomRoles', () => {
	it('should list only the custom roles', async () => {
		const context = loadOptionsContext();
		context.helpers.httpRequestWithAuthentication.mockResolvedValue({
			global: [
				{ ...role('global:member', 'Member'), systemRole: true },
				{ ...role('global:support-3c4d5e', 'Support'), systemRole: false },
			],
			project: [
				{ ...role('project:viewer', 'Project Viewer'), systemRole: true },
				{ ...role('project:auditor-1a2b3c', 'Auditor'), systemRole: false },
			],
		});

		const result = await getCustomRoles.call(context);

		expect(result).toEqual([
			{ name: 'Support (Global)', value: 'global:support-3c4d5e', description: undefined },
			{ name: 'Auditor (Project)', value: 'project:auditor-1a2b3c', description: undefined },
		]);
	});

	it('should throw the error of a roles request that fails with 403, because no custom role is known', async () => {
		const context = loadOptionsContext();
		const error = new NodeApiError(mock<INode>(), {}, { httpCode: '403' });
		context.helpers.httpRequestWithAuthentication.mockRejectedValue(error);

		await expect(getCustomRoles.call(context)).rejects.toBe(error);
	});
});

describe('getRoleMappingRuleRoles', () => {
	it.each([
		{ parameters: { type: 'instance' }, names: ['Member'] },
		{ parameters: { type: 'project' }, names: ['Project Viewer'] },
		{ parameters: {}, names: ['Member (Global)', 'Project Viewer (Project)'] },
	])(
		'should list the roles $names for the rule parameters $parameters',
		async ({ parameters, names }) => {
			const context = loadOptionsContext(parameters);
			context.helpers.httpRequestWithAuthentication.mockResolvedValue({
				global: [role('global:owner', 'Owner'), role('global:member', 'Member')],
				project: [role('project:viewer', 'Project Viewer')],
			});

			const result = await getRoleMappingRuleRoles.call(context);

			expect(result.map(({ name }) => name)).toEqual(names);
		},
	);
});

describe('getRoleScopes', () => {
	const GLOBAL_ONLY_SCOPE = 'user:create';
	const PROJECT_ONLY_SCOPE = 'project:manageMembers';

	it.each([
		{ parameters: { roleType: 'global' }, scopes: [GLOBAL_ONLY_SCOPE] },
		{ parameters: { roleType: 'project' }, scopes: [PROJECT_ONLY_SCOPE] },
		{ parameters: { roleSlug: 'global:support-3c4d5e' }, scopes: [GLOBAL_ONLY_SCOPE] },
		{ parameters: { roleSlug: 'project:auditor-1a2b3c' }, scopes: [PROJECT_ONLY_SCOPE] },
		{ parameters: { roleType: '' }, scopes: [PROJECT_ONLY_SCOPE, GLOBAL_ONLY_SCOPE] },
		{ parameters: {}, scopes: [PROJECT_ONLY_SCOPE, GLOBAL_ONLY_SCOPE] },
	])(
		'should list the scopes that a role with $parameters can have',
		async ({ parameters, scopes }) => {
			const result = await getRoleScopes.call(loadOptionsContext(parameters));

			const values = result.map(({ value }) => value);
			expect(
				values.filter((value) => value === GLOBAL_ONLY_SCOPE || value === PROJECT_ONLY_SCOPE),
			).toEqual(scopes);
		},
	);

	it('should show the scope as the name, with its description when it has one', async () => {
		const result = await getRoleScopes.call(loadOptionsContext({ roleType: 'project' }));

		const scopes = new Map(result.map(({ value, ...texts }) => [value, texts]));
		expect(scopes.get('app:read')).toEqual({
			name: 'app:read',
			description: 'View app details and versions.',
		});
		expect(scopes.get('folder:move')).toEqual({ name: 'folder:move', description: undefined });
	});
});
