import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { ProjectRepository, type Project, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { createUser } from '@test-integration/db/users';

import { AssistantUsageEvent } from '../database/assistant-usage-event.entity';
import { AssistantUsageRepository } from '../database/assistant-usage.repository';

let repository: AssistantUsageRepository;
let alice: User;
let project: Project;

const events = () => Container.get(DataSource).getRepository(AssistantUsageEvent);

beforeAll(async () => {
	await testModules.loadModules(['instance-ai']);
	await testDb.init();
	repository = Container.get(AssistantUsageRepository);
});
beforeEach(async () => {
	alice = await createUser({ firstName: 'Alice', lastName: 'Archer' });
	project = await createTeamProject();
});
afterEach(async () => {
	await events().clear();
});
afterAll(async () => await testDb.terminate());

describe('AssistantUsageRepository', () => {
	it('records an event with its details', async () => {
		await repository.addEvent(
			{
				type: 'card-answered',
				userId: alice.id,
				threadId: 't-1',
				projectId: project.id,
				data: { toolName: 'workflows', approved: true },
			},
			{},
		);

		await expect(events().find()).resolves.toEqual([
			expect.objectContaining({
				type: 'card-answered',
				userId: alice.id,
				threadId: 't-1',
				projectId: project.id,
				data: { toolName: 'workflows', approved: true },
				resourceId: null,
				inputTokens: null,
			}),
		]);
	});

	it('gives an event of a thread the project of the latest message of the thread', async () => {
		const otherProject = await createTeamProject();
		const message = { type: 'message-sent' as const, userId: alice.id, threadId: 't-1' };
		await repository.addEvent({ ...message, projectId: otherProject.id }, {});
		await repository.addEvent({ ...message, projectId: project.id }, {});
		// A created resource has the project of the resource, not of the thread.
		await repository.addResourceEvent(
			{
				...message,
				type: 'resource-created',
				projectId: otherProject.id,
				resourceType: 'workflow',
				resourceId: 'wf-1',
			},
			{},
		);
		const rating = { type: 'response-rated' as const, userId: alice.id };

		await repository.addThreadEvent({ ...rating, threadId: 't-1' }, {});
		await repository.addThreadEvent({ ...rating, threadId: 't-2' }, {});

		const ratings = await events().find({
			where: { type: 'response-rated' },
			order: { id: 'ASC' },
		});
		expect(ratings.map((row) => [row.threadId, row.projectId])).toEqual([
			['t-1', project.id],
			['t-2', null],
		]);
	});

	it('records a created resource once, however often it is reported', async () => {
		const created = {
			type: 'resource-created' as const,
			userId: alice.id,
			threadId: 't-1',
			projectId: null,
			resourceType: 'agent',
			resourceId: 'agent-1',
		};
		await repository.addResourceEvent(created, {});
		await repository.addResourceEvent({ ...created, threadId: 't-2' }, {});
		// The same ID with another resource type is another resource.
		await repository.addResourceEvent({ ...created, resourceType: 'workflow' }, {});
		// Other events can name the resource any number of times.
		const rated = { type: 'response-rated' as const, userId: alice.id, threadId: 't-1' };
		await events().insert([
			{ ...rated, projectId: null, resourceType: 'agent', resourceId: 'agent-1' },
			{ ...rated, projectId: null, resourceType: 'agent', resourceId: 'agent-1' },
		]);

		const rows = await events().find({ order: { id: 'ASC' } });
		expect(rows.map((row) => [row.type, row.resourceType, row.threadId])).toEqual([
			['resource-created', 'agent', 't-1'],
			['resource-created', 'workflow', 't-1'],
			['response-rated', 'agent', 't-1'],
			['response-rated', 'agent', 't-1'],
		]);
	});

	it('records a changed resource once for each thread', async () => {
		const modified = {
			type: 'resource-modified' as const,
			userId: alice.id,
			threadId: 't-1',
			projectId: null,
			resourceType: 'workflow',
			resourceId: 'wf-1',
		};
		await repository.addResourceEvent(modified, {});
		await repository.addResourceEvent(modified, {});
		await repository.addResourceEvent({ ...modified, threadId: 't-2' }, {});
		// A creation of the same resource is another event.
		await repository.addResourceEvent({ ...modified, type: 'resource-created' }, {});

		const rows = await events().find({ order: { id: 'ASC' } });
		expect(rows.map((row) => [row.type, row.threadId])).toEqual([
			['resource-modified', 't-1'],
			['resource-modified', 't-2'],
			['resource-created', 't-1'],
		]);
	});

	it('records the tokens of each model as one row', async () => {
		const scope = { userId: alice.id, threadId: 't-1', projectId: null };
		await repository.addTokenUsage(
			[
				{
					...scope,
					model: 'anthropic/claude-sonnet-4-5',
					inputTokens: 1500,
					outputTokens: 75,
					cacheReadTokens: 1000,
					cacheWriteTokens: 300,
				},
				{
					...scope,
					model: 'anthropic/claude-haiku-4-5',
					inputTokens: 600,
					outputTokens: 18,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
				},
			],
			{},
		);
		await repository.addTokenUsage([], {});

		await expect(events().find({ order: { id: 'ASC' } })).resolves.toEqual([
			expect.objectContaining({
				type: 'tokens-used',
				model: 'anthropic/claude-sonnet-4-5',
				inputTokens: 1500,
				outputTokens: 75,
				cacheReadTokens: 1000,
				cacheWriteTokens: 300,
				resourceId: null,
			}),
			expect.objectContaining({ type: 'tokens-used', model: 'anthropic/claude-haiku-4-5' }),
		]);
	});

	it('keeps the records of a deleted project', async () => {
		await repository.addEvent(
			{ type: 'message-sent', userId: alice.id, threadId: 't-1', projectId: project.id },
			{},
		);

		await Container.get(ProjectRepository).delete({ id: project.id });

		await expect(events().find()).resolves.toEqual([
			expect.objectContaining({ userId: alice.id, threadId: 't-1', projectId: null }),
		]);
	});

	it('deletes the events created before a date', async () => {
		const message = { type: 'message-sent' as const, userId: alice.id, projectId: null };
		await events().insert([
			{ ...message, threadId: 't-1', createdAt: new Date('2025-01-01T00:00:00.000Z') },
			{ ...message, threadId: 't-2', createdAt: new Date('2026-11-10T00:00:00.000Z') },
		]);

		await expect(
			repository.deleteCreatedBefore(new Date('2026-01-01T00:00:00.000Z'), {}),
		).resolves.toBe(1);
		await expect(events().find()).resolves.toEqual([expect.objectContaining({ threadId: 't-2' })]);
	});
});
