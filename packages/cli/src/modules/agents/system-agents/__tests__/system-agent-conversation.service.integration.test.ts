import type { AgentMessage } from '@n8n/agents';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import {
	createAgentSession,
	createAgentSessionMessage,
	deleteAgentSessions,
	ensureInstanceAgent,
} from '@test-integration/db/agents';
import { createMember, createOwner } from '@test-integration/db/users';

import { AgentExecutionService } from '../../agent-execution.service';
import { AgentMessageQueueService } from '../../agent-message-queue.service';
import { AgentMessageQueueRepository } from '../../repositories/agent-message-queue.repository';
import { SystemAgentRegistry } from '../system-agent-registry';
import {
	SystemAgentConversationService,
	type SystemAgentThreadListScope,
} from '../system-agent-conversation.service';

const AGENT_ID = 'conversation-test-agent';

const text = (role: 'user' | 'assistant', value: string): AgentMessage => ({
	role,
	content: [{ type: 'text', text: value }],
});

describe('SystemAgentConversationService', () => {
	let service: SystemAgentConversationService;
	let project: Project;
	let otherProject: Project;
	let ownerId: string;
	let otherOwnerId: string;
	let currentThreadId: string;
	let scope: SystemAgentThreadListScope;

	const base = new Date('2026-01-01T10:00:00.000Z');
	const at = (offsetMs: number) => new Date(base.getTime() + offsetMs);

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
		service = Container.get(SystemAgentConversationService);
		await ensureInstanceAgent(AGENT_ID, 'Conversation test agent');
		await ensureInstanceAgent('other-instance-agent', 'Other agent');
		project = await createTeamProject();
		otherProject = await createTeamProject();
		ownerId = (await createMember()).id;
		otherOwnerId = (await createMember()).id;
	});

	beforeEach(async () => {
		await deleteAgentSessions();
		currentThreadId = await createSession({ title: 'Current' });
		scope = {
			agentId: AGENT_ID,
			userId: ownerId,
			projectId: project.id,
			excludeThreadId: currentThreadId,
		};
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	/** A session with one opening user message. */
	async function createSession(
		options: Partial<Parameters<typeof createAgentSession>[0]> & { started?: boolean } = {},
	): Promise<string> {
		const owner = options.ownerId ?? ownerId;
		const id = await createAgentSession({
			agentId: AGENT_ID,
			projectId: project.id,
			updatedAt: base,
			...options,
			ownerId: owner,
		});
		if (options.started !== false) {
			await createAgentSessionMessage({
				threadId: id,
				ownerId: owner,
				role: 'user',
				content: text('user', 'opening message'),
				createdAt: at(0),
			});
		}
		return id;
	}

	async function addMessage(
		threadId: string,
		options: Omit<Parameters<typeof createAgentSessionMessage>[0], 'threadId' | 'ownerId'>,
	): Promise<string> {
		return await createAgentSessionMessage({ threadId, ownerId, ...options });
	}

	describe('internal turns', () => {
		let user: User;
		const threadId = 'internal-thread';
		const start = async (agentId = AGENT_ID) =>
			await service.startInternalTurn({
				agentId,
				threadId,
				projectId: project.id,
				user,
				messageId: 'machine-input',
				options: { task: 'review' },
			});

		beforeAll(async () => {
			user = await createOwner();
			Container.get(SystemAgentRegistry).register({
				agentId: AGENT_ID,
				name: 'Conversation test agent',
				visibility: 'internal',
				authorizeUser: async () => true,
				authorize: async () => true,
				prepareTurn: vi.fn(),
			});
		});

		it('does not report a turn as inactive when Agents metadata is unavailable', async () => {
			vi.spyOn(Container.get(DataSource), 'hasMetadata').mockReturnValueOnce(false);

			await expect(service.isInternalTurnActive(AGENT_ID, threadId)).rejects.toThrow(
				'Cannot check system agent turn status because the Agents module is not loaded.',
			);
		});

		it('cancels pending work only for the specified agent and tolerates missing sessions', async () => {
			await expect(service.cancelInternalTurn(AGENT_ID, threadId)).resolves.toBe('absent');
			await start();
			await service.cancelInternalTurn('other-instance-agent', threadId);
			await expect(service.isInternalTurnActive('other-instance-agent', threadId)).resolves.toBe(
				false,
			);
			await expect(service.isInternalTurnActive(AGENT_ID, threadId)).resolves.toBe(true);
			await expect(service.cancelInternalTurn(AGENT_ID, threadId)).resolves.toBe('discarded');
			await expect(service.isInternalTurnActive(AGENT_ID, threadId)).resolves.toBe(false);
			expect(await Container.get(AgentMessageQueueRepository).listPending(threadId)).toEqual([]);
		});

		it('keeps a stopped claim active until finalization and ignores its stale queue row', async () => {
			await start();
			const queue = Container.get(AgentMessageQueueService);
			const claim = await queue.claimNext(threadId, async () => true);
			if (!claim) throw new Error('Expected a claimed turn');
			const signal = Container.get(AgentExecutionService).getAbortSignal(
				claim.admission.executionId,
			);
			expect(signal.aborted).toBe(false);
			await expect(service.cancelInternalTurn(AGENT_ID, threadId)).resolves.toBe('running');
			expect(signal.aborted).toBe(true);
			await expect(service.isInternalTurnActive(AGENT_ID, threadId)).resolves.toBe(true);
			await queue.recordFailure(claim, new Error('Stopped'), signal);
			const rows = Container.get(AgentMessageQueueRepository);
			expect(await rows.findThreadIds()).toContain(threadId);
			await expect(service.isInternalTurnActive(AGENT_ID, threadId)).resolves.toBe(false);
			await expect(queue.claimNext(threadId, async () => true)).resolves.toBeNull();
			expect(await rows.hasItems(threadId)).toBe(false);
		});

		it('rejects a public provider before creating a session', async () => {
			const agentId = 'other-instance-agent';
			Container.get(SystemAgentRegistry).register({
				agentId,
				name: 'Other agent',
				visibility: 'user',
				authorizeUser: async () => true,
				authorize: async () => true,
				prepareTurn: vi.fn(),
			});
			await expect(start(agentId)).rejects.toThrow('Internal agent not found');
			await expect(
				service.findThread({ ...scope, agentId, userId: user.id }, threadId),
			).resolves.toBeNull();
		});

		it('queues one hidden input in the requested session even after a retry', async () => {
			await start();
			await start();
			expect(await Container.get(AgentMessageQueueRepository).listPending(threadId)).toMatchObject([
				{
					payload: { kind: 'system', options: { task: 'review' } },
					message: { origin: { hidden: true } },
				},
			]);
			await expect(
				service.findThread({ ...scope, userId: user.id }, threadId),
			).resolves.toMatchObject({ id: threadId });
		});
	});

	describe('threads', () => {
		it('lists only the started private top-level sessions of the user with the agent', async () => {
			const mine = await createSession({ title: 'Mine' });
			await createSession({ ownerId: otherOwnerId });
			await createSession({ projectId: otherProject.id });
			await createSession({ accessScope: 'project' });
			await createSession({ parentThreadId: mine });
			await createSession({ agentId: 'other-instance-agent' });
			await createSession({ started: false });

			await expect(service.listThreads(scope, 10)).resolves.toEqual([
				{ id: mine, title: 'Mine', updatedAt: base },
			]);
			await expect(service.countThreads(scope)).resolves.toBe(1);
		});

		it('leaves out sessions that hold only hidden or unconsumed rows', async () => {
			const shown = await createSession({ title: 'Rollout shown' });
			const hiddenOnly = await createSession({ title: 'Rollout hidden', started: false });
			await addMessage(hiddenOnly, {
				role: 'user',
				content: text('user', 'hidden kick-off'),
				origin: { source: 'chat', hidden: true },
			});
			const queuedOnly = await createSession({ title: 'Rollout queued', started: false });
			await addMessage(queuedOnly, {
				role: 'user',
				content: text('user', 'still queued'),
				modelContextAt: null,
			});

			await expect(service.listThreads(scope, 10)).resolves.toEqual([
				{ id: shown, title: 'Rollout shown', updatedAt: base },
			]);
			await expect(service.countThreads(scope)).resolves.toBe(1);
			const found = await service.searchThreads(scope, {
				query: 'rollout',
				match: [{ roles: ['user'], text: 'rollout' }],
				limit: 10,
			});
			expect(found.map((row) => row.id)).toEqual([shown]);
		});

		it('lists the newest sessions first, within the limit', async () => {
			const old = await createSession({ updatedAt: at(1000) });
			const newest = await createSession({ updatedAt: at(3000) });
			await createSession({ updatedAt: at(0) });

			const rows = await service.listThreads(scope, 2);

			expect(rows.map((row) => row.id)).toEqual([newest, old]);
		});

		it('searches titles and shown messages that match a filter', async () => {
			const byTitle = await createSession({ title: 'Blue-Heron rollout', updatedAt: at(2000) });
			const byMessage = await createSession({ title: null, updatedAt: at(1000) });
			await addMessage(byMessage, { role: 'user', content: text('user', 'Codename BLUE-HERON') });
			const byOtherRole = await createSession();
			await addMessage(byOtherRole, {
				role: 'assistant',
				content: text('assistant', 'blue-heron'),
				origin: null,
			});
			const hidden = await createSession();
			await addMessage(hidden, {
				role: 'user',
				content: text('user', 'blue-heron'),
				origin: { source: 'chat', hidden: true },
			});
			const unconsumed = await createSession();
			await addMessage(unconsumed, {
				role: 'user',
				content: text('user', 'blue-heron'),
				modelContextAt: null,
			});

			const rows = await service.searchThreads(scope, {
				query: 'blue-heron',
				match: [{ roles: ['user'], text: 'blue-heron' }],
				limit: 10,
			});

			expect(rows).toEqual([
				{ id: byTitle, title: 'Blue-Heron rollout', updatedAt: at(2000) },
				{ id: byMessage, title: '', updatedAt: at(1000) },
			]);
		});

		it('treats wildcards in the query and filters as literal text', async () => {
			const threadId = await createSession({ title: 'Plain' });
			await addMessage(threadId, { role: 'user', content: text('user', 'plain text') });

			const rows = await service.searchThreads(scope, {
				query: '%',
				match: [{ text: '_' }, { containsAny: ['%'] }],
				limit: 10,
			});

			expect(rows).toEqual([]);
		});

		it('finds an owned session only', async () => {
			const threadId = await createSession({ title: null });
			const shared = await createSession({ accessScope: 'project' });

			await expect(service.findThread(scope, threadId)).resolves.toEqual({
				id: threadId,
				title: '',
			});
			await expect(
				service.findThread({ ...scope, userId: otherOwnerId }, threadId),
			).resolves.toBeNull();
			await expect(
				service.findThread({ ...scope, projectId: otherProject.id }, threadId),
			).resolves.toBeNull();
			await expect(service.findThread(scope, shared)).resolves.toBeNull();
		});
	});

	describe('readMessages', () => {
		it('reads shown messages in runtime order', async () => {
			const threadId = await createSession({ started: false });
			await addMessage(threadId, {
				role: 'user',
				content: text('user', 'hidden kick-off'),
				createdAt: at(500),
				origin: { source: 'chat', hidden: true },
			});
			const first = await addMessage(threadId, {
				role: 'user',
				content: text('user', 'build it'),
				createdAt: at(1000),
			});
			// Sent while the first turn ran, consumed after its reply.
			const followUp = await addMessage(threadId, {
				role: 'user',
				content: text('user', 'post it too'),
				createdAt: at(1500),
				modelContextAt: at(3000),
			});
			const reply = await addMessage(threadId, {
				role: 'assistant',
				content: text('assistant', 'Built.'),
				createdAt: at(2000),
				origin: null,
			});
			await addMessage(threadId, {
				role: 'user',
				content: text('user', 'never consumed'),
				createdAt: at(2500),
				modelContextAt: null,
			});

			const rows = await service.readMessages(scope, threadId, {
				order: 'oldest-first',
				limit: 10,
			});

			expect(rows.map((row) => row.id)).toEqual([first, reply, followUp]);
			expect(rows[2]).toEqual({
				id: followUp,
				role: 'user',
				createdAt: at(3000),
				content: JSON.stringify(text('user', 'post it too')),
			});
		});

		it('applies filters, the message id, the boundary, the order, and the limit', async () => {
			const threadId = await createSession({ started: false });
			const ids: string[] = [];
			for (const [index, role] of (['user', 'assistant', 'user', 'assistant'] as const).entries()) {
				ids.push(
					await addMessage(threadId, {
						role,
						content: text(role, `${role} ${index}${index === 1 ? ' tool' : ''}`),
						createdAt: at(index * 1000),
						origin: role === 'user' ? { source: 'chat' } : null,
					}),
				);
			}
			const read = async (query: Partial<Parameters<typeof service.readMessages>[2]>) =>
				(
					await service.readMessages(scope, threadId, {
						order: 'oldest-first',
						limit: 10,
						...query,
					})
				).map((row) => row.id);

			await expect(read({ match: [{ roles: ['user'] }] })).resolves.toEqual([ids[0], ids[2]]);
			await expect(read({ match: [{ text: 'USER 2' }] })).resolves.toEqual([ids[2]]);
			await expect(
				read({
					match: [{ roles: ['assistant'], containsNone: ['tool'] }, { containsAny: ['user 0'] }],
				}),
			).resolves.toEqual([ids[0], ids[3]]);
			await expect(read({ messageId: ids[1] })).resolves.toEqual([ids[1]]);
			await expect(
				read({ boundary: { createdAt: at(2000), id: ids[2], side: 'before', inclusive: true } }),
			).resolves.toEqual([ids[0], ids[1], ids[2]]);
			await expect(
				read({ boundary: { createdAt: at(1000), id: ids[1], side: 'after' } }),
			).resolves.toEqual([ids[2], ids[3]]);
			await expect(read({ order: 'newest-first', limit: 2 })).resolves.toEqual([ids[3], ids[2]]);
		});

		it('reads nothing from a session that the scope does not own', async () => {
			const threadId = await createSession();
			const shared = await createSession({ accessScope: 'project' });
			const query = { order: 'oldest-first', limit: 10 } as const;

			await expect(
				service.readMessages({ ...scope, userId: otherOwnerId }, threadId, query),
			).resolves.toEqual([]);
			await expect(
				service.readMessages({ ...scope, projectId: otherProject.id }, threadId, query),
			).resolves.toEqual([]);
			await expect(
				service.readMessages({ ...scope, agentId: 'other-instance-agent' }, threadId, query),
			).resolves.toEqual([]);
			await expect(service.readMessages(scope, shared, query)).resolves.toEqual([]);
			await expect(service.readMessages(scope, threadId, query)).resolves.toHaveLength(1);
		});
	});
});
