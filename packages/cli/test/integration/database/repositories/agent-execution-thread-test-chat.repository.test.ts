import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { createAgent } from '@test-integration/db/agents';

import { AgentExecutionThread } from '@/modules/agents/entities/agent-execution-thread.entity';
import { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import type { TestChatSimulatorChoice } from '@/modules/agents/types/test-chat-simulator';

const llmMock = { simulator: 'llm-mock' } as const;

describe('AgentExecutionThreadRepository test chat marker', () => {
	let db: DataSource;
	let repository: AgentExecutionThreadRepository;
	let agentId: string;
	let projectId: string;

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
		db = Container.get(DataSource);
		repository = Container.get(AgentExecutionThreadRepository);
		({ id: projectId } = await createTeamProject());
		agentId = randomUUID();
		await createAgent({
			id: agentId,
			name: 'Test chat marker',
			projectId,
			integrations: [],
			tools: {},
			skills: {},
		});
	}, 60_000);

	afterEach(async () => {
		await db.getRepository(AgentExecutionThread).delete({ agentId });
	});
	afterAll(async () => await testDb.terminate());

	async function createThread() {
		return await db.getRepository(AgentExecutionThread).save({
			id: randomUUID(),
			agentId,
			agentName: 'Test chat marker',
			projectId,
			sessionNumber: 1,
		});
	}

	it('reports an existing thread as not a test chat until it is marked', async () => {
		const thread = await createThread();

		await expect(repository.findTestChatState(thread.id)).resolves.toEqual({
			testChat: false,
			simulator: null,
			hadWorld: false,
		});
	});

	it('reports nothing for a thread that does not exist yet', async () => {
		await expect(repository.findTestChatState(randomUUID())).resolves.toBeUndefined();
	});

	it('marks an existing thread, and the marker and the simulator are read back', async () => {
		const thread = await createThread();
		const gym: TestChatSimulatorChoice = { simulator: 'gym', providers: ['slack'] };

		await expect(repository.markTestChat(thread.id, gym)).resolves.toEqual({
			simulator: gym,
			started: true,
		});
		await expect(repository.findTestChatState(thread.id)).resolves.toEqual({
			testChat: true,
			simulator: gym,
			hadWorld: false,
		});
	});

	it('keeps the first saved simulator when a later turn marks the thread again', async () => {
		const thread = await createThread();

		await repository.markTestChat(thread.id, { simulator: 'gym' });

		// The later turn learns the saved simulator, not its own.
		await expect(repository.markTestChat(thread.id, llmMock)).resolves.toEqual({
			simulator: { simulator: 'gym' },
			started: false,
		});
		await expect(repository.findTestChatState(thread.id)).resolves.toEqual({
			testChat: true,
			simulator: { simulator: 'gym' },
			hadWorld: false,
		});
	});

	it('starts the test chat for one call only when many mark the thread at once', async () => {
		const thread = await createThread();

		const marks = await Promise.all(
			Array.from({ length: 8 }, async () => await repository.markTestChat(thread.id, llmMock)),
		);

		expect(marks.map((mark) => mark?.simulator)).toEqual(Array(8).fill(llmMock));
		expect(marks.filter((mark) => mark?.started)).toHaveLength(1);
	});

	it('marks that the chat had a world, and a later mark without a world keeps it', async () => {
		const thread = await createThread();

		await repository.markTestChat(thread.id, llmMock, true);
		await repository.markTestChat(thread.id, llmMock);

		await expect(repository.findTestChatState(thread.id)).resolves.toEqual({
			testChat: true,
			simulator: llmMock,
			hadWorld: true,
		});
	});

	it('marks only the given thread', async () => {
		const marked = await createThread();
		const other = await createThread();

		await repository.markTestChat(marked.id, llmMock);

		await expect(repository.findTestChatState(other.id)).resolves.toEqual({
			testChat: false,
			simulator: null,
			hadWorld: false,
		});
	});

	it('reports nothing when the thread to mark does not exist', async () => {
		await expect(repository.markTestChat(randomUUID(), llmMock)).resolves.toBeUndefined();
	});
});
