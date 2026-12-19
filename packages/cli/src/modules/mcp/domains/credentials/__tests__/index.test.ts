import {
	CredentialRestrictionsProviderProxy,
	CredentialsFinderService,
	EventService,
	UrlService,
} from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { CredentialsEntity, Project, User } from '@n8n/db';
import type { ICredentialType } from 'n8n-workflow';

import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';
import { credentialActions } from '../index';

import { CredentialTypes } from '@/credential-types';
import { CredentialsService } from '@/credentials/credentials.service';
import { ProjectService } from '@/services/project.service.ee';

const example: ICredentialType = {
	name: 'exampleApi',
	displayName: 'Example',
	properties: [],
	authenticate: {
		type: 'generic',
		properties: { headers: { Authorization: '={{$credentials.token}}' } },
	},
	test: { request: { baseURL: 'https://example.test', url: '/me' } },
};
const catalog = new Catalog(credentialActions());
const call: Call = {
	user: new User(),
	ctx: {},
	scopes: ['credential:read', 'credential:create', 'credential:update'],
	signal: new AbortController().signal,
};
const project = Object.assign(new Project(), { id: 'team', type: 'team' as const });
const selected = { projectId: 'team', type: 'exampleApi' };
const create = { name: 'create_credential_stub', input: { ...selected, name: 'Example' } };
const saved = Object.assign(new CredentialsEntity(), {
	id: 'credential',
	name: 'Example',
	type: 'exampleApi',
	data: 'private',
	usageScope: 'project' as const,
});
const target = { projectId: 'team', credentialId: 'credential' };
const testCredential = { name: 'test_credential', input: target };
const connect = { name: 'connect_credential', input: target };
const update = {
	name: 'update_credential_description',
	input: { ...target, description: ' Orders ' },
};
const editorUrl = 'https://example.test/n8n/projects/team/credentials/credential';

describe('Credential operations', () => {
	const projects = mockInstance(ProjectService);
	const url = mockInstance(UrlService);
	const events = mockInstance(EventService);
	const types = mockInstance(CredentialTypes);
	const service = mockInstance(CredentialsService);
	const finder = mockInstance(CredentialsFinderService);
	const restrictions = mockInstance(CredentialRestrictionsProviderProxy);

	beforeEach(() => {
		vi.clearAllMocks();
		url.getInstanceBaseUrl.mockReturnValue('https://example.test/n8n');
		projects.getProjectWithScope.mockResolvedValue(project);
		restrictions.findRestrictions.mockResolvedValue([null]);
		types.getByName.mockReturnValue(example);
		service.isOAuthCredentialType.mockReturnValue(false);
		finder.findCredentialForUser.mockResolvedValue(saved);
		service.findCredentialOwningProject.mockResolvedValue(project);
	});

	it('shows form requirements without defaults or internal fields', async () => {
		service.isOAuthCredentialType.mockReturnValue(true);
		types.getProperties.mockReturnValue([
			{
				name: 'clientId',
				displayName: 'Client ID',
				type: 'string',
				required: true,
				default: 'private',
			},
			{ name: 'authUrl', displayName: 'Internal', type: 'hidden', default: 'private' },
			{ name: 'oauthTokenData', displayName: 'Internal', type: 'json', default: {} },
		]);
		const result = await catalog.execute(call, 'read_operation', {
			name: 'get_credential_schema',
			input: selected,
		});
		expect(result).toMatchObject({
			...selected,
			restricted: false,
			oauth: true,
			connectionTest: 'editor',
			fields: [{ name: 'clientId', label: 'Client ID', type: 'string', required: true }],
		});
		expect(JSON.stringify(result)).not.toContain('private');
	});

	it('creates an empty project credential and sends the user to its editor', async () => {
		service.createStubCredential.mockResolvedValue(saved);
		const result = await catalog.execute(call, 'write_operation', create);
		expect(result).toMatchObject({
			credentialId: 'credential',
			editorUrl,
			nextStep: expect.stringContaining('editor'),
		});
		expect(JSON.stringify(result)).not.toContain('private');
		expect(service.createStubCredential).toHaveBeenCalledWith(create.input, call.user);
		expect(events.emit).toHaveBeenCalledWith(
			'credentials-created',
			expect.objectContaining({ credentialId: 'credential', projectId: 'team' }),
		);
	});

	it('changes only the requested description without returning stored values', async () => {
		await expect(catalog.execute(call, 'write_operation', update)).resolves.toEqual({
			...target,
			updated: true,
		});
		expect(service.updateDescription).toHaveBeenCalledWith(
			call.user,
			'credential',
			'Orders',
			call.ctx,
		);
	});

	it('hands OAuth to the authorized editor without passing URL parameters', async () => {
		url.getInstanceBaseUrl.mockReturnValue('https://example.test/n8n/?private');
		const result = await catalog.execute(call, 'read_operation', connect);
		expect(result).toEqual({ ...target, editorUrl, nextStep: expect.stringContaining('OAuth') });
		expect(finder.findCredentialForUser).toHaveBeenCalledWith(
			'credential',
			call.user,
			['credential:read', 'credential:update'],
			{ excludeSeeOnlyRoles: true },
		);
	});

	it('tests the saved connection by ID and returns only its status', async () => {
		service.testById.mockResolvedValue({ status: 'OK', message: 'private' });
		await expect(catalog.execute(call, 'write_operation', testCredential)).resolves.toEqual({
			...target,
			status: 'passed',
		});
		expect(service.testById).toHaveBeenCalledWith(call.user, 'credential');
	});

	it('omits provider diagnostics on failure and gives the editor link', async () => {
		service.testById.mockResolvedValue({ status: 'Error', message: 'private' });
		const result = await catalog.execute(call, 'write_operation', testCredential);
		expect(result).toMatchObject({ editorUrl, status: 'failed' });
		expect(JSON.stringify(result)).not.toContain('private');
	});

	it.each<Partial<ICredentialType>>([
		{ test: undefined },
		{ test: { request: { baseURL: '={{ $credentials.host }}' } } },
		{ test: { request: { baseURL: 'https://example.test', method: 'POST' } } },
		{ preAuthentication: async () => ({}) },
		{ extends: ['oAuth2Api'] },
	])('leaves interactive or custom tests to the editor: %o', async (overrides) => {
		types.getByName.mockReturnValue({ ...example, ...overrides });
		await expect(catalog.execute(call, 'write_operation', testCredential)).resolves.toMatchObject({
			editorUrl,
			status: 'not_tested',
			nextStep: expect.stringContaining('editor'),
		});
		expect(service.testById).not.toHaveBeenCalled();
	});

	it.each([create, update, testCredential])(
		'rejects extra form data for $name',
		async (request) => {
			await expect(
				catalog.execute(call, 'write_operation', {
					name: request.name,
					input: { ...request.input, data: { value: 'private' } },
				}),
			).rejects.toThrow('Invalid input');
		},
	);

	it.each([create, update, testCredential])(
		'does not accept a list grant for $name',
		async (request) => {
			await expect(
				catalog.execute({ ...call, scopes: ['credential:list'] }, 'write_operation', request),
			).rejects.toThrow('Operation not available');
		},
	);

	it('does not authorize a provider request with a read-only grant', async () => {
		await expect(
			catalog.execute({ ...call, scopes: ['credential:read'] }, 'write_operation', testCredential),
		).rejects.toThrow('Operation not available');
	});

	it('checks project permissions again before creating a credential', async () => {
		projects.getProjectWithScope.mockResolvedValue(null);
		await expect(catalog.execute(call, 'write_operation', create)).rejects.toThrow(
			'Project not available',
		);
		expect(service.createStubCredential).not.toHaveBeenCalled();
	});

	it('does not offer or create a restricted type', async () => {
		restrictions.findRestrictions.mockResolvedValue([
			{
				reason: 'typeRestricted',
				restriction: { name: 'exampleApi', available: false, matchedRuleId: 'private' },
			},
		]);
		await expect(
			catalog.execute(call, 'read_operation', { name: 'get_credential_schema', input: selected }),
		).resolves.toEqual({ ...selected, restricted: true });
		await expect(catalog.execute(call, 'write_operation', create)).rejects.toThrow(
			'Credential type restricted',
		);
		expect(service.createStubCredential).not.toHaveBeenCalled();
	});

	it('refuses a different owning project even when both are accessible', async () => {
		service.findCredentialOwningProject.mockResolvedValue(
			Object.assign(new Project(), { id: 'other' }),
		);
		await expect(catalog.execute(call, 'write_operation', update)).rejects.toThrow(
			'Credential not available',
		);
		expect(service.updateDescription).not.toHaveBeenCalled();
	});

	it.each([
		null,
		Object.assign(new CredentialsEntity(), saved, { isManaged: true }),
		Object.assign(new CredentialsEntity(), saved, { isResolvable: true }),
		Object.assign(new CredentialsEntity(), saved, { usageScope: 'instance' as const }),
	])('does not link unavailable credentials (%#)', async (record) => {
		finder.findCredentialForUser.mockResolvedValue(record);
		await expect(catalog.execute(call, 'read_operation', connect)).rejects.toThrow(
			'Credential not available',
		);
	});
});
