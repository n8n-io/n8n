import { testDb, testModules, createTeamProject } from '@n8n/backend-test-utils';
import { GLOBAL_OWNER_ROLE, type User } from '@n8n/db';
import { Container } from '@n8n/di';

import { createAgent } from '@test-integration/db/agents';
import { createUserShell } from '@test-integration/db/users';

import { GoldCaseRepository } from '../repositories/gold-case.repository';

let owner: User;
let repository: GoldCaseRepository;

/** A fresh agent for each test: `testDb.truncate` does not accept module entities. */
async function newAgentId(): Promise<string> {
	const project = await createTeamProject();
	return (await createAgent({ name: 'test agent', projectId: project.id })).id;
}

async function newCase(agentId: string, threadId = 'thread-1') {
	return await repository.upsert({
		agentId,
		threadId,
		state: 'gold',
		userMessages: ['hello'],
		createdBy: owner.id,
	});
}

beforeAll(async () => {
	await testModules.loadModules(['agents', 'agent-evals']);
	await testDb.init();
	owner = await createUserShell(GLOBAL_OWNER_ROLE);
	repository = Container.get(GoldCaseRepository);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('GoldCaseRepository (integration)', () => {
	it('gives a new row the source manual', async () => {
		const row = await newCase(await newAgentId());

		expect(row.source).toBe('manual');
	});

	it('setGoalIfEmpty writes into a null goal and returns true', async () => {
		const agentId = await newAgentId();
		const row = await newCase(agentId);

		expect(await repository.setGoalIfEmpty(row.id, 'found goal')).toBe(true);
		expect((await repository.findByThread(agentId, 'thread-1'))?.goal).toBe('found goal');
	});

	it('setGoalIfEmpty keeps a goal that is set and returns false', async () => {
		const agentId = await newAgentId();
		const row = await newCase(agentId);
		await repository.updateGoal(agentId, 'thread-1', 'user goal');

		expect(await repository.setGoalIfEmpty(row.id, 'found goal')).toBe(false);
		expect((await repository.findByThread(agentId, 'thread-1'))?.goal).toBe('user goal');
	});

	it('updateGoal overwrites the goal and returns true', async () => {
		const agentId = await newAgentId();
		const row = await newCase(agentId);
		await repository.setGoalIfEmpty(row.id, 'first');

		expect(await repository.updateGoal(agentId, 'thread-1', 'second')).toBe(true);
		expect((await repository.findByThread(agentId, 'thread-1'))?.goal).toBe('second');
	});

	it('updateGoal returns false for an unknown thread', async () => {
		const agentId = await newAgentId();

		expect(await repository.updateGoal(agentId, 'unknown', 'goal')).toBe(false);
	});

	describe('updateGoldMessages', () => {
		it('replaces the messages of a gold case and returns true', async () => {
			const agentId = await newAgentId();
			await newCase(agentId);

			expect(await repository.updateGoldMessages(agentId, 'thread-1', ['hello', 'more'])).toBe(
				true,
			);
			const row = await repository.findByThread(agentId, 'thread-1');
			expect(row?.userMessages).toEqual(['hello', 'more']);
			expect(row?.state).toBe('gold');
		});

		it('keeps a rejected case as it is and returns false', async () => {
			const agentId = await newAgentId();
			await newCase(agentId);
			await repository.upsert({
				agentId,
				threadId: 'thread-1',
				state: 'rejected',
				userMessages: ['hello'],
				createdBy: owner.id,
			});

			expect(await repository.updateGoldMessages(agentId, 'thread-1', ['hello', 'more'])).toBe(
				false,
			);
			const row = await repository.findByThread(agentId, 'thread-1');
			expect(row?.userMessages).toEqual(['hello']);
			expect(row?.state).toBe('rejected');
		});

		it('does not add a row for a session without a case and returns false', async () => {
			const agentId = await newAgentId();

			expect(await repository.updateGoldMessages(agentId, 'thread-1', ['hello'])).toBe(false);
			expect(await repository.findByThread(agentId, 'thread-1')).toBeNull();
		});

		it('does not change the case of another agent', async () => {
			const agentId = await newAgentId();
			const otherAgentId = await newAgentId();
			await newCase(otherAgentId);

			expect(await repository.updateGoldMessages(agentId, 'thread-1', ['other'])).toBe(false);
			expect((await repository.findByThread(otherAgentId, 'thread-1'))?.userMessages).toEqual([
				'hello',
			]);
		});
	});
});
