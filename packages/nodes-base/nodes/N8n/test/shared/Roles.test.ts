import type { ILoadOptionsFunctions, INode } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { getGlobalRoles, getProjectRoles } from '../../shared/Roles';

const role = (slug: string, displayName: string, licensed = true) => ({
	slug,
	displayName,
	description: null,
	licensed,
});

const loadOptionsContext = () => {
	const context = mockDeep<ILoadOptionsFunctions>();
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
