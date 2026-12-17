import type { CredentialListItem } from '@n8n/agents';
import { mockInstance } from '@n8n/backend-test-utils';
import type { CredentialsEntity, User } from '@n8n/db';
import type { IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import { CredentialsHelper } from '@/credentials-helper';

import { AgentsCredentialProvider } from '../adapters/agents-credential-provider';
import { AgentRepository } from '../repositories/agent.repository';

const additionalData = mock<IWorkflowExecuteAdditionalData>();
const getBaseMock = vi.fn<(...args: unknown[]) => Promise<IWorkflowExecuteAdditionalData>>();

vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: async (...args: unknown[]) => await getBaseMock(...args),
}));

const credentialsHelper = mockInstance(CredentialsHelper);
// No agent row: nothing is shared with the agent in these tests.
mockInstance(AgentRepository);

beforeEach(() => {
	vi.clearAllMocks();
	getBaseMock.mockResolvedValue(additionalData);
});

function credential(overrides: Partial<CredentialsEntity>): CredentialsEntity {
	return {
		id: 'cred-1',
		name: 'Slack',
		type: 'slackApi',
		...overrides,
	} as CredentialsEntity;
}

function listItem(overrides: Partial<CredentialListItem>): CredentialListItem {
	return {
		id: 'cred-1',
		name: 'Slack',
		type: 'slackApi',
		...overrides,
	};
}

describe('AgentsCredentialProvider', () => {
	it('lists workflow-scoped credentials when a request user is provided', async () => {
		const credentialsService = mock<CredentialsService>();
		const user = { id: 'user-1' } as User;
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			{
				...listItem({ id: 'allowed' }),
				description: null,
				createdAt: '2024-01-01T00:00:00.000Z',
				updatedAt: '2024-01-01T00:00:00.000Z',
				scopes: [],
				isManaged: false,
				isGlobal: false,
				isResolvable: false,
				currentUserHasAccess: true,
				homeProject: null,
				sharedWithProjects: [],
				sharedRoute: 'project',
			},
		]);

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1', user);

		await expect(provider.list()).resolves.toEqual([
			{ id: 'allowed', name: 'Slack', type: 'slackApi' },
		]);
		expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(user, {
			projectId: 'project-1',
			excludePersonalRoute: true,
			excludeResolvable: true,
		});
		expect(credentialsService.findAllCredentialIdsForProject).not.toHaveBeenCalled();
	});

	it('returns project credentials when no request user is provided', async () => {
		const credentialsService = mock<CredentialsService>();
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			credential({ id: 'project-cred', name: 'Project Slack' }),
		]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1');

		await expect(provider.list()).resolves.toEqual([
			{ id: 'project-cred', name: 'Project Slack', type: 'slackApi' },
		]);
		expect(credentialsService.findAllCredentialIdsForProject).toHaveBeenCalledWith('project-1');
		expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).not.toHaveBeenCalled();
	});

	it('returns global credentials when no request user is provided', async () => {
		const credentialsService = mock<CredentialsService>();
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([
			credential({ id: 'global-cred', name: 'Global OpenAI', type: 'openAiApi' }),
		]);

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1');

		await expect(provider.list()).resolves.toEqual([
			{ id: 'global-cred', name: 'Global OpenAI', type: 'openAiApi' },
		]);
		expect(credentialsService.findAllGlobalCredentialIds).toHaveBeenCalled();
		expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).not.toHaveBeenCalled();
	});

	it('merges project and global credentials without duplicates when no request user is provided', async () => {
		const credentialsService = mock<CredentialsService>();
		const sharedCred = credential({ id: 'shared-cred', name: 'Shared Slack' });
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			credential({ id: 'project-cred', name: 'Project Slack' }),
			sharedCred,
		]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([
			sharedCred,
			credential({ id: 'global-cred', name: 'Global OpenAI', type: 'openAiApi' }),
		]);

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1');

		await expect(provider.list()).resolves.toEqual([
			{ id: 'project-cred', name: 'Project Slack', type: 'slackApi' },
			{ id: 'shared-cred', name: 'Shared Slack', type: 'slackApi' },
			{ id: 'global-cred', name: 'Global OpenAI', type: 'openAiApi' },
		]);
	});

	it.each([false, true])(
		'excludes end-user credentials with a request user: %s',
		async (withUser) => {
			const credentialsService = mock<CredentialsService>();
			const fixed = credential({ id: 'fixed', isResolvable: false });
			const endUser = credential({ id: 'end-user', isResolvable: true });
			credentialsService.findAllCredentialIdsForProject.mockResolvedValue([fixed, endUser]);
			credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				mock({ id: fixed.id, name: fixed.name, type: fixed.type, isResolvable: false }),
			]);
			const provider = new AgentsCredentialProvider(
				credentialsService,
				'project-1',
				withUser ? mock<User>() : undefined,
			);

			await expect(provider.list()).resolves.toEqual([listItem({ id: 'fixed' })]);
			await expect(provider.resolve(endUser.id)).rejects.toThrow('not found or not accessible');
			expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
		},
	);

	it('resolves a project credential when no request user is provided', async () => {
		const credentialsService = mock<CredentialsService>();
		const projectCred = credential({ id: 'project-cred', name: 'Project Slack' });
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([projectCred]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
		credentialsHelper.getDecrypted.mockResolvedValue({ apiKey: 'project-secret' });

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1');

		await expect(provider.resolve('project-cred')).resolves.toEqual({ apiKey: 'project-secret' });
		expect(credentialsHelper.getDecrypted).toHaveBeenCalledWith(
			additionalData,
			{ id: 'project-cred', name: 'Project Slack' },
			'slackApi',
			'internal',
		);
		// `getBase` must be project-scoped — it supplies the project's variables.
		expect(getBaseMock).toHaveBeenCalledWith({ userId: undefined, projectId: 'project-1' });
	});

	it('resolves a global credential when no request user is provided', async () => {
		const credentialsService = mock<CredentialsService>();
		const globalCred = credential({ id: 'global-cred', name: 'Global OpenAI', type: 'openAiApi' });
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([globalCred]);
		credentialsHelper.getDecrypted.mockResolvedValue({ apiKey: 'global-secret' });

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1');

		await expect(provider.resolve('global-cred')).resolves.toEqual({ apiKey: 'global-secret' });
		expect(credentialsHelper.getDecrypted).toHaveBeenCalledWith(
			additionalData,
			{ id: 'global-cred', name: 'Global OpenAI' },
			'openAiApi',
			'internal',
		);
	});

	// Expression evaluation itself (a stored `={{ $secrets... }}` resolving to
	// plaintext, and a missing secret rejecting) is covered against a real
	// `CredentialsHelper` in `test/integration/agents/agents-credential-provider.test.ts`.
	it('defaults apiKey to an empty string for a credential type that has none', async () => {
		const credentialsService = mock<CredentialsService>();
		const bearerCred = credential({
			id: 'bearer-cred',
			name: 'MCP bearer',
			type: 'httpBearerAuth',
		});
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([bearerCred]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
		credentialsHelper.getDecrypted.mockResolvedValue({ token: 'bearer-token' });

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1');

		await expect(provider.resolve('bearer-cred')).resolves.toEqual({
			token: 'bearer-token',
			apiKey: '',
		});
	});

	it('rejects resolve for a credential not in project or global scope when no request user is provided', async () => {
		const credentialsService = mock<CredentialsService>();
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			credential({ id: 'project-cred' }),
		]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([
			credential({ id: 'global-cred', type: 'openAiApi' }),
		]);

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1');

		await expect(provider.resolve('unknown-cred')).rejects.toThrow(
			'Credential "unknown-cred" not found or not accessible',
		);
	});

	it('resolves a credential the user can access when a request user is provided', async () => {
		const credentialsService = mock<CredentialsService>();
		const user = { id: 'user-1' } as User;
		const projectCred = credential({ id: 'allowed', name: 'Slack' });
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			{
				...listItem({ id: 'allowed' }),
				description: null,
				createdAt: '2024-01-01T00:00:00.000Z',
				updatedAt: '2024-01-01T00:00:00.000Z',
				scopes: [],
				isManaged: false,
				isGlobal: false,
				isResolvable: false,
				currentUserHasAccess: true,
				homeProject: null,
				sharedWithProjects: [],
				sharedRoute: 'project',
			},
		]);
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([projectCred]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
		credentialsHelper.getDecrypted.mockResolvedValue({ apiKey: 'secret' });

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1', user);

		await expect(provider.resolve('allowed')).resolves.toEqual({ apiKey: 'secret' });
		expect(getBaseMock).toHaveBeenCalledWith({ userId: 'user-1', projectId: 'project-1' });
		expect(credentialsHelper.getDecrypted).toHaveBeenCalledWith(
			additionalData,
			{ id: 'allowed', name: 'Slack' },
			'slackApi',
			'internal',
		);
	});

	it('rejects resolve for a credential accessible to the project but not to the request user', async () => {
		const credentialsService = mock<CredentialsService>();
		const user = { id: 'user-1' } as User;
		// The user has no accessible credentials, but the project itself can
		// see `forbidden-cred` — this must not be resolvable/decryptable by the user.
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			credential({ id: 'forbidden-cred' }),
		]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);

		const provider = new AgentsCredentialProvider(credentialsService, 'project-1', user);

		await expect(provider.resolve('forbidden-cred')).rejects.toThrow(
			'Credential "forbidden-cred" not found or not accessible',
		);
		expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
	});

	it('serves a run with its own ctx and keeps the scope of the original provider', async () => {
		const credentialsService = mock<CredentialsService>();
		const user = { id: 'user-1' } as User;
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			{
				...listItem({ id: 'allowed' }),
				description: null,
				createdAt: '2024-01-01T00:00:00.000Z',
				updatedAt: '2024-01-01T00:00:00.000Z',
				scopes: [],
				isManaged: false,
				isGlobal: false,
				isResolvable: false,
				currentUserHasAccess: true,
				homeProject: null,
				sharedWithProjects: [],
				sharedRoute: 'project',
			},
		]);
		const buildCtx = {};
		const runCtx = { requester: { id: 'user-2', type: 'person' as const, role: {} as never } };

		const provider = new AgentsCredentialProvider(
			credentialsService,
			'project-1',
			user,
			'agent-1',
			buildCtx,
		);
		const bound = provider.withContext(runCtx);

		expect(provider.ctx).toBe(buildCtx);
		expect(bound.ctx).toBe(runCtx);
		// The bound provider keeps the user and the project of the original one.
		await expect(bound.list()).resolves.toEqual([
			{ id: 'allowed', name: 'Slack', type: 'slackApi' },
		]);
		expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(user, {
			projectId: 'project-1',
			excludePersonalRoute: true,
			excludeResolvable: true,
		});
		expect(credentialsService.findAllCredentialIdsForProject).not.toHaveBeenCalled();
	});
});
