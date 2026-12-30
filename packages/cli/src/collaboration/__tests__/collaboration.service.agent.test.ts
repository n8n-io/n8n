import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';

import type { AgentProjectLookupProxy, CollaborationState } from '@n8n/backend-services';

import { CollaborationService } from '../collaboration.service';
import type {
	AgentOpenedMessage,
	AgentClosedMessage,
	AgentWriteAccessRequestedMessage,
	AgentWriteAccessReleaseRequestedMessage,
} from '../collaboration.message';
import type { Push } from '@/push';
import type { UserRepository } from '@n8n/db';
import type { AccessService } from '@/services/access.service';
import type { Logger } from '@n8n/backend-common';
import type { ErrorReporter } from 'n8n-core';

import { UnexpectedError } from '@n8n/errors';
import type { OnPushMessage } from '@/push/types';
import { userHasScopes } from '@/permissions.ee/check-access';

vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn().mockResolvedValue(true),
}));

describe('CollaborationService — agent messages', () => {
	let service: CollaborationService;
	let state: Mocked<CollaborationState>;
	let push: Mocked<Push>;
	let userRepository: Mocked<UserRepository>;
	let agentProjectLookup: Mocked<AgentProjectLookupProxy>;
	let errorReporter: Mocked<ErrorReporter>;

	beforeEach(() => {
		vi.clearAllMocks();
		state = mock<CollaborationState>();
		push = mock<Push>();
		userRepository = mock<UserRepository>();
		agentProjectLookup = mock<AgentProjectLookupProxy>();
		errorReporter = mock<ErrorReporter>();

		// `toIUser` is called on the user returned by the repository.
		userRepository.getByIds.mockResolvedValue([]);
		userRepository.findOne.mockResolvedValue({
			id: 'user-1',
			toIUser: () => ({ id: 'user-1' }),
		} as unknown as User);

		agentProjectLookup.getProjectIdById.mockResolvedValue('project-1');

		state.getAgentCollaborators.mockResolvedValue([]);

		service = new CollaborationService(
			mock<Logger>(),
			errorReporter,
			push,
			state,
			userRepository,
			mock<AccessService>(),
			agentProjectLookup,
			mock<GlobalConfig>({ path: '/n8n/', endpoints: { rest: 'api' } }),
		);
	});

	const userId = 'user-1' as User['id'];

	it('adds an agent collaborator on agentOpened', async () => {
		const msg: AgentOpenedMessage = { type: 'agentOpened', agentId: 'agent-1' };

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.addAgentCollaborator).toHaveBeenCalledWith('agent-1', userId, 'client-1');
	});

	it('sends only the selected public picture to agent collaborators', async () => {
		const lastSeen = new Date().toISOString();
		state.getAgentCollaborators.mockResolvedValue([{ userId, clientId: 'client-1', lastSeen }]);
		const image = {
			storedAt: 'fs' as const,
			storageKey: 'private',
			mimeType: 'image/png' as const,
			hash: 'abc',
		};
		const user = mock<User>({
			id: userId,
			avatar: {
				source: 'sso',
				background: 'pink',
				sso: { ...image, provider: 'idp.example', syncedAt: lastSeen },
				upload: { ...image, storageKey: 'inactive' },
			},
		});
		user.toIUser.mockReturnValue({
			id: userId,
			firstName: 'Sam',
			lastName: 'Lee',
			email: 'sam@example.com',
		});
		userRepository.getByIds.mockResolvedValue([user]);

		await service.handleUserMessage(userId, 'client-1', {
			type: 'agentOpened',
			agentId: 'agent-1',
		});

		expect(userRepository.getByIds).toHaveBeenCalledTimes(1);
		expect(push.sendToUsers).toHaveBeenCalledExactlyOnceWith(
			{
				type: 'collaboratorsChanged',
				data: {
					agentId: 'agent-1',
					collaborators: [
						{
							lastSeen,
							user: {
								...user.toIUser(),
								avatar: {
									source: 'sso',
									background: 'pink',
									sso: { url: '/n8n/api/users/user-1/avatar/sso?v=abc' },
								},
							},
						},
					],
				},
			},
			[userId],
		);
	});

	it('does not add a collaborator on agentOpened when the user lacks read access', async () => {
		vi.mocked(userHasScopes).mockResolvedValueOnce(false);
		const msg: AgentOpenedMessage = { type: 'agentOpened', agentId: 'agent-1' };

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.addAgentCollaborator).not.toHaveBeenCalled();
	});

	it('does not add a collaborator on agentOpened when no project owns the agent', async () => {
		agentProjectLookup.getProjectIdById.mockResolvedValueOnce(null);
		const msg: AgentOpenedMessage = { type: 'agentOpened', agentId: 'agent-1' };

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(agentProjectLookup.getProjectIdById).toHaveBeenCalledWith('agent-1');
		expect(userHasScopes).not.toHaveBeenCalled();
		expect(state.addAgentCollaborator).not.toHaveBeenCalled();
	});

	it('releases the agent write lock on agentClosed when the client holds it', async () => {
		state.releaseAgentWriteLockIfHolder.mockResolvedValue(true);
		const msg: AgentClosedMessage = { type: 'agentClosed', agentId: 'agent-1' };

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.releaseAgentWriteLockIfHolder).toHaveBeenCalledWith('agent-1', 'client-1', userId);
		expect(state.removeAgentCollaborator).toHaveBeenCalledWith('agent-1', 'client-1');
	});

	it('does not release the lock on agentClosed when a different client holds it', async () => {
		state.releaseAgentWriteLockIfHolder.mockResolvedValue(false);
		const msg: AgentClosedMessage = { type: 'agentClosed', agentId: 'agent-1' };

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.releaseAgentWriteLock).not.toHaveBeenCalled();
		expect(state.removeAgentCollaborator).toHaveBeenCalledWith('agent-1', 'client-1');
	});

	it('does not remove a collaborator on agentClosed when the user lacks read access', async () => {
		vi.mocked(userHasScopes).mockResolvedValueOnce(false);
		const msg: AgentClosedMessage = { type: 'agentClosed', agentId: 'agent-1' };

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.releaseAgentWriteLockIfHolder).not.toHaveBeenCalled();
		expect(state.removeAgentCollaborator).not.toHaveBeenCalled();
	});

	it('sets the agent write lock on agentWriteAccessRequested when no lock exists', async () => {
		state.acquireAgentWriteLock.mockResolvedValue(true);
		const msg: AgentWriteAccessRequestedMessage = {
			type: 'agentWriteAccessRequested',
			agentId: 'agent-1',
			force: false,
		};

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.acquireAgentWriteLock).toHaveBeenCalledWith('agent-1', 'client-1', userId);
	});

	it('does not set the lock on a non-forced request when another client holds it', async () => {
		state.acquireAgentWriteLock.mockResolvedValue(false);
		const msg: AgentWriteAccessRequestedMessage = {
			type: 'agentWriteAccessRequested',
			agentId: 'agent-1',
			force: false,
		};

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.setAgentWriteLock).not.toHaveBeenCalled();
	});

	it('does not set the lock on agentWriteAccessRequested when the user lacks write access', async () => {
		vi.mocked(userHasScopes).mockResolvedValueOnce(false);
		const msg: AgentWriteAccessRequestedMessage = {
			type: 'agentWriteAccessRequested',
			agentId: 'agent-1',
			force: false,
		};

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.acquireAgentWriteLock).not.toHaveBeenCalled();
		expect(state.acquireAgentWriteLockForce).not.toHaveBeenCalled();
		expect(state.setAgentWriteLock).not.toHaveBeenCalled();
	});

	it('force-acquires the lock on a forced request when the same user holds it', async () => {
		state.getAgentWriteLock.mockResolvedValue({ clientId: 'other-client', userId: 'user-1' });
		state.acquireAgentWriteLockForce.mockResolvedValue(true);
		const msg: AgentWriteAccessRequestedMessage = {
			type: 'agentWriteAccessRequested',
			agentId: 'agent-1',
			force: true,
		};

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.acquireAgentWriteLockForce).toHaveBeenCalledWith('agent-1', 'client-1', userId);
	});

	it('releases the lock on agentWriteAccessReleaseRequested when the client holds it', async () => {
		state.releaseAgentWriteLockIfHolder.mockResolvedValue(true);
		const msg: AgentWriteAccessReleaseRequestedMessage = {
			type: 'agentWriteAccessReleaseRequested',
			agentId: 'agent-1',
		};

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.releaseAgentWriteLockIfHolder).toHaveBeenCalledWith('agent-1', 'client-1', userId);
	});

	it('does not release the lock on agentWriteAccessReleaseRequested when a different client holds it', async () => {
		state.releaseAgentWriteLockIfHolder.mockResolvedValue(false);
		const msg: AgentWriteAccessReleaseRequestedMessage = {
			type: 'agentWriteAccessReleaseRequested',
			agentId: 'agent-1',
		};

		await service.handleUserMessage(userId, 'client-1', msg);

		expect(state.releaseAgentWriteLock).not.toHaveBeenCalled();
	});

	describe('init() error reporting', () => {
		const getRegisteredMessageHandler = () => {
			service.init();
			const call = push.on.mock.calls.find(([eventName]) => eventName === 'message');
			expect(call).toBeDefined();
			return call![1] as (event: OnPushMessage) => Promise<void>;
		};

		it('reports genuine unexpected internal errors with only safe messageType and no raw msg or userId', async () => {
			const internalError = new Error('Unexpected state store failure');
			state.addAgentCollaborator.mockRejectedValueOnce(internalError);
			const onMessage = getRegisteredMessageHandler();

			await onMessage({
				userId,
				pushRef: 'push-ref-secret',
				msg: { type: 'agentOpened', agentId: 'agent-1' },
			});

			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			const reportedError = errorReporter.error.mock.calls[0][0] as UnexpectedError;
			expect(reportedError).toBeInstanceOf(UnexpectedError);
			expect(reportedError.message).toBe('Error handling CollaborationService push message');
			expect(reportedError.cause).toBe(internalError);
			expect(reportedError.extra).toEqual({ messageType: 'agentOpened' });
			expect(reportedError.extra).not.toHaveProperty('msg');
			expect(reportedError.extra).not.toHaveProperty('userId');
			expect(reportedError.extra).not.toHaveProperty('pushRef');

			const serializedExtra = JSON.stringify(reportedError.extra);
			expect(serializedExtra).not.toContain(userId);
			expect(serializedExtra).not.toContain('push-ref-secret');
			expect(serializedExtra).not.toContain('agent-1');
		});

		it('omits messageType when message type is unknown or payload is malformed', async () => {
			const onMessage = getRegisteredMessageHandler();

			await onMessage({
				userId,
				pushRef: 'push-ref-1',
				msg: { type: 'alice@example.com', secret: 'customer-payload' },
			});

			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			const reportedError = errorReporter.error.mock.calls[0][0] as UnexpectedError;
			expect(reportedError).toBeInstanceOf(UnexpectedError);
			expect(reportedError.extra).toEqual({});

			const serializedExtra = JSON.stringify(reportedError.extra);
			expect(serializedExtra).not.toContain('alice@example.com');
			expect(serializedExtra).not.toContain('customer-payload');
			expect(serializedExtra).not.toContain(userId);
		});

		it('does not report transient infrastructure errors', async () => {
			const transientError = Object.assign(new Error('Connection refused'), {
				code: 'ECONNREFUSED',
			});
			state.addAgentCollaborator.mockRejectedValueOnce(transientError);
			const onMessage = getRegisteredMessageHandler();

			await onMessage({
				userId,
				pushRef: 'push-ref-1',
				msg: { type: 'agentOpened', agentId: 'agent-1' },
			});

			expect(errorReporter.error).not.toHaveBeenCalled();
		});
	});
});
