import type { Logger } from '@n8n/backend-common';
import type { UserRepository } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { Publisher, PushProxy, RoleService } from '@n8n/backend-services';

import { AgentPushRecipientsService } from '../agent-push-recipients.service';
import { AgentExecutionUpdateBroadcaster } from '../agent-execution-update-broadcaster';
import type { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';

import { SystemAgentRegistry } from '../system-agents/system-agent-registry';

const update = {
	projectId: 'project-1',
	agentId: 'agent-1',
	threadId: 'thread-1',
	executionId: 'execution-1',
};

describe('AgentExecutionUpdateBroadcaster', () => {
	const logger = mock<Logger>();
	const userRepository = mock<UserRepository>();
	const roleService = mock<RoleService>();
	const push = mock<PushProxy>();
	const publisher = mock<Publisher>();
	const instanceSettings = mock<InstanceSettings>();
	const threadRepository = mock<AgentExecutionThreadRepository>();
	const thread = mock<AgentExecutionThread>({
		projectId: 'project-1',
		agentId: 'agent-1',
		accessScope: 'project',
		ownerId: null,
	});
	let broadcaster: AgentExecutionUpdateBroadcaster;
	let systemAgents: SystemAgentRegistry;

	beforeEach(() => {
		vi.clearAllMocks();
		logger.scoped.mockReturnValue(logger);
		roleService.rolesWithScope.mockResolvedValue([]);
		userRepository.findIdsWithGlobalOrProjectRoles.mockResolvedValue(['user-1', 'user-2']);
		threadRepository.findOneBy.mockResolvedValue(thread);
		Object.defineProperties(instanceSettings, {
			isWorker: { value: false, configurable: true },
			isMultiMain: { value: false, configurable: true },
		});
		systemAgents = new SystemAgentRegistry();
		broadcaster = new AgentExecutionUpdateBroadcaster(
			logger,
			new AgentPushRecipientsService(userRepository, roleService),
			push,
			publisher,
			instanceSettings,
			threadRepository,
			systemAgents,
		);
	});

	it('keeps internal thread updates out of push and the relay', async () => {
		systemAgents.register({
			agentId: update.agentId,
			name: 'Internal',
			visibility: 'internal',
			authorizeUser: async () => true,
			authorize: async () => true,
			prepareTurn: vi.fn(),
		});
		Object.defineProperty(instanceSettings, 'isMultiMain', { value: true, configurable: true });
		broadcaster.notify(update);
		broadcaster.handleRelay({ data: update, userIds: ['user-1'] });
		await new Promise((resolve) => setImmediate(resolve));
		expect(push.sendToUsers).not.toHaveBeenCalled();
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});

	it('sends project-scoped invalidations locally and relays them from workers', async () => {
		Object.defineProperty(instanceSettings, 'isWorker', { value: true, configurable: true });

		broadcaster.notify(update);

		await vi.waitFor(() =>
			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'relay-agent-execution-update',
				payload: { data: update, userIds: ['user-1', 'user-2'] },
			}),
		);
		expect(push.sendToUsers).toHaveBeenCalledWith({ type: 'agentExecutionUpdated', data: update }, [
			'user-1',
			'user-2',
		]);
	});

	it('sends a generated thread title to the users of the thread and relays it from workers', async () => {
		Object.defineProperty(instanceSettings, 'isWorker', { value: true, configurable: true });
		const title = {
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			title: 'Berlin rain alert',
		};

		broadcaster.notifyThreadTitleUpdated(title);

		await vi.waitFor(() =>
			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'relay-agent-thread-title-update',
				payload: { data: title, userIds: ['user-1', 'user-2'] },
			}),
		);
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{ type: 'agentThreadTitleUpdated', data: title },
			['user-1', 'user-2'],
		);

		push.sendToUsers.mockClear();
		broadcaster.handleThreadTitleRelay({ data: title, userIds: ['user-2'] });
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{ type: 'agentThreadTitleUpdated', data: title },
			['user-2'],
		);
	});

	it('sends no thread title for a thread of another agent', async () => {
		broadcaster.notifyThreadTitleUpdated({
			projectId: 'project-1',
			agentId: 'agent-2',
			threadId: 'thread-1',
			title: 'Berlin rain alert',
		});

		await vi.waitFor(() => expect(threadRepository.findOneBy).toHaveBeenCalled());
		await new Promise((resolve) => setImmediate(resolve));
		expect(push.sendToUsers).not.toHaveBeenCalled();
	});

	it('delivers relayed invalidations locally without publishing them again', () => {
		broadcaster.handleRelay({ data: update, userIds: ['user-2'] });

		expect(push.sendToUsers).toHaveBeenCalledWith({ type: 'agentExecutionUpdated', data: update }, [
			'user-2',
		]);
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});

	it('sends private execution, task, and queue updates only to the owner through the relay', async () => {
		Object.defineProperty(instanceSettings, 'isWorker', { value: true, configurable: true });
		threadRepository.findOneBy.mockResolvedValue({
			...thread,
			accessScope: 'user',
			ownerId: 'user-2',
		});
		broadcaster.notify(update);
		broadcaster.notifyBackgroundJobsUpdated('agent-1', 'thread-1');
		broadcaster.notifyQueueUpdated('thread-1');
		await vi.waitFor(() => expect(publisher.publishCommand).toHaveBeenCalledTimes(3));
		for (const [command] of publisher.publishCommand.mock.calls) {
			expect(command).toMatchObject({ payload: { userIds: ['user-2'] } });
		}
		for (const [, userIds] of push.sendToUsers.mock.calls) expect(userIds).toEqual(['user-2']);
	});

	it('resolves the owner of a private thread by agent:execute, so chat-only members get updates', async () => {
		threadRepository.findOneBy.mockResolvedValue({
			...thread,
			accessScope: 'user',
			ownerId: 'user-2',
		});

		broadcaster.notify(update);

		await vi.waitFor(() => expect(push.sendToUsers).toHaveBeenCalled());
		expect(roleService.rolesWithScope).toHaveBeenCalledWith('project', ['agent:execute']);
		expect(roleService.rolesWithScope).not.toHaveBeenCalledWith('project', ['agent:read']);
	});

	it('resolves the readers of a shared project thread by agent:read', async () => {
		broadcaster.notify(update);

		await vi.waitFor(() => expect(push.sendToUsers).toHaveBeenCalled());
		expect(roleService.rolesWithScope).toHaveBeenCalledWith('project', ['agent:read']);
	});

	it.each(['isWorker', 'isMultiMain'] as const)(
		'delivers parent task updates locally and relays them with %s',
		async (mode) => {
			Object.defineProperty(instanceSettings, mode, { value: true, configurable: true });
			const data = { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' };
			broadcaster.notifyBackgroundJobsUpdated('agent-1', 'thread-1');
			await vi.waitFor(() =>
				expect(publisher.publishCommand).toHaveBeenCalledWith({
					command: 'relay-agent-background-tasks-update',
					payload: { data, userIds: ['user-1', 'user-2'] },
				}),
			);
			expect(push.sendToUsers).toHaveBeenCalledWith({ type: 'agentBackgroundTasksUpdated', data }, [
				'user-1',
				'user-2',
			]);
		},
	);

	it('sends task updates without a relay on a single main', async () => {
		broadcaster.notifyBackgroundJobsUpdated('agent-1', 'thread-1');
		await vi.waitFor(() => expect(push.sendToUsers).toHaveBeenCalledOnce());
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});

	it('skips task updates for projects without members', async () => {
		userRepository.findIdsWithGlobalOrProjectRoles.mockResolvedValue([]);
		broadcaster.notifyBackgroundJobsUpdated('agent-1', 'thread-1');
		await vi.waitFor(() =>
			expect(userRepository.findIdsWithGlobalOrProjectRoles).toHaveBeenCalledWith(
				expect.objectContaining({ projectIds: ['project-1'] }),
			),
		);
		expect(push.sendToUsers).not.toHaveBeenCalled();
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});

	it.each([
		['handleBackgroundJobsRelay', 'agentBackgroundTasksUpdated'],
		['handleQueueRelay', 'agentMessageQueueUpdated'],
	] as const)('delivers %s updates without another relay', (handler, type) => {
		const data = { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' };
		broadcaster[handler]({ data, userIds: ['user-2'] });
		expect(push.sendToUsers).toHaveBeenCalledWith({ type, data }, ['user-2']);
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});

	it('skips missing or unrelated parent threads and contains lookup errors', async () => {
		threadRepository.findOneBy
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ ...thread, agentId: 'other-agent' });
		broadcaster.notifyBackgroundJobsUpdated('agent-1', 'missing');
		broadcaster.notifyBackgroundJobsUpdated('agent-1', 'unrelated');
		await vi.waitFor(() => expect(threadRepository.findOneBy).toHaveBeenCalledTimes(2));
		expect(push.sendToUsers).not.toHaveBeenCalled();
		threadRepository.findOneBy.mockRejectedValueOnce(new Error('lookup failed'));
		broadcaster.notifyBackgroundJobsUpdated('agent-1', 'thread-1');
		await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledOnce());
	});

	it('contains project lookup and relay failures', async () => {
		userRepository.findIdsWithGlobalOrProjectRoles.mockRejectedValueOnce(
			new Error('lookup failed'),
		);
		broadcaster.notify(update);
		await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(1));
		expect(push.sendToUsers).not.toHaveBeenCalled();

		Object.defineProperty(instanceSettings, 'isMultiMain', { value: true, configurable: true });
		publisher.publishCommand.mockRejectedValueOnce(new Error('relay failed'));
		broadcaster.notify(update);
		await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(2));

		expect(push.sendToUsers).toHaveBeenCalledWith({ type: 'agentExecutionUpdated', data: update }, [
			'user-1',
			'user-2',
		]);
	});
});
