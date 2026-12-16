import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { GLOBAL_OWNER_ROLE, type User } from '@n8n/db';
import { Container } from '@n8n/di';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { createAgent } from '@test-integration/db/agents';
import { createUserShell } from '@test-integration/db/users';

import { ModelComparisonRepository } from '../model-comparison.repository';
import {
	QualityCheckScheduleRepository,
	type NewQualityCheckSchedule,
} from '../quality-check-schedule.repository';

const MODEL = { model: 'openai/gpt-4o', credential: 'cred-1' };
const CANDIDATE = { model: 'openai/gpt-4.1', credential: 'cred-1' };

let owner: User;
let schedules: QualityCheckScheduleRepository;
let comparisons: ModelComparisonRepository;

beforeAll(async () => {
	await testModules.loadModules(['agents', 'agent-evals']);
	await testDb.init();
	owner = await createUserShell(GLOBAL_OWNER_ROLE);
	schedules = Container.get(QualityCheckScheduleRepository);
	comparisons = Container.get(ModelComparisonRepository);
});

afterAll(async () => {
	await testDb.terminate();
});

async function newAgent() {
	const project = await createTeamProject();
	const agent = await createAgent({ projectId: project.id });
	return { projectId: project.id, agentId: agent.id };
}

function scheduleOf(
	agentId: string,
	projectId: string,
	overrides: Partial<NewQualityCheckSchedule> = {},
): NewQualityCheckSchedule {
	return {
		agentId,
		projectId,
		cadence: 'weekly',
		spendCapUsd: 5,
		runAsUserId: owner.id,
		baseline: MODEL,
		models: [CANDIDATE],
		repeats: 1,
		...overrides,
	};
}

describe('QualityCheckScheduleRepository', () => {
	it('stores a schedule and finds it', async () => {
		const { agentId, projectId } = await newAgent();
		await schedules.upsert(scheduleOf(agentId, projectId));

		const row = await schedules.find(agentId);

		expect(row).toMatchObject({
			agentId,
			projectId,
			cadence: 'weekly',
			spendCapUsd: 5,
			runAsUserId: owner.id,
			models: [CANDIDATE],
			lastOutcome: null,
		});
	});

	it('replaces the cadence and the cap on a second save', async () => {
		const { agentId, projectId } = await newAgent();
		await schedules.upsert(scheduleOf(agentId, projectId));
		await schedules.upsert(scheduleOf(agentId, projectId, { cadence: 'monthly', spendCapUsd: 9 }));

		expect(await schedules.find(agentId)).toMatchObject({ cadence: 'monthly', spendCapUsd: 9 });
	});

	it('records the outcome of a check', async () => {
		const { agentId, projectId } = await newAgent();
		await schedules.upsert(scheduleOf(agentId, projectId));
		const lastRunAt = new Date('2026-12-16T10:00:00.000Z');

		await schedules.recordOutcome(agentId, {
			lastRunAt,
			lastOutcome: 'skipped-busy',
			lastError: 'busy',
		});

		const row = await schedules.find(agentId);
		expect(row?.lastOutcome).toBe('skipped-busy');
		expect(row?.lastError).toBe('busy');
		expect(row?.lastRunAt?.toISOString()).toBe(lastRunAt.toISOString());
	});

	it('lists only the schedules that are not disabled', async () => {
		const active = await newAgent();
		const disabled = await newAgent();
		await schedules.upsert(scheduleOf(active.agentId, active.projectId));
		await schedules.upsert(
			scheduleOf(disabled.agentId, disabled.projectId, { cadence: 'disabled' }),
		);

		const ids = (await schedules.listActive()).map(({ agentId }) => agentId);

		expect(ids).toContain(active.agentId);
		expect(ids).not.toContain(disabled.agentId);
	});

	it('tells which agents still have a schedule', async () => {
		const kept = await newAgent();
		const other = await newAgent();
		await schedules.upsert(scheduleOf(kept.agentId, kept.projectId));

		const existing = await schedules.findExistingAgentIds([kept.agentId, other.agentId]);

		expect([...existing]).toEqual([kept.agentId]);
	});

	it('removes the schedule with the agent', async () => {
		const { agentId, projectId } = await newAgent();
		await schedules.upsert(scheduleOf(agentId, projectId));

		await Container.get(AgentRepository).delete({ id: agentId });

		expect(await schedules.find(agentId)).toBeNull();
	});

	it('removes a schedule', async () => {
		const { agentId, projectId } = await newAgent();
		await schedules.upsert(scheduleOf(agentId, projectId));

		await schedules.remove(agentId);

		expect(await schedules.find(agentId)).toBeNull();
	});
});

describe('ModelComparisonRepository.listScheduledIdsBefore', () => {
	it('lists only the other finished scheduled comparisons of the agent', async () => {
		const { agentId } = await newAgent();
		const create = async (trigger: 'manual' | 'schedule') =>
			await comparisons.create({
				agentId,
				createdBy: owner.id,
				baseline: MODEL,
				models: [CANDIDATE],
				repeats: 1,
				skipped: [],
				trigger,
			});
		const manual = await create('manual');
		const finished = await create('schedule');
		const running = await create('schedule');
		const kept = await create('schedule');
		await comparisons.update(manual.id, { status: 'completed' });
		await comparisons.update(finished.id, { status: 'failed' });
		await comparisons.update(running.id, { status: 'running' });
		await comparisons.update(kept.id, { status: 'completed' });

		expect(await comparisons.listScheduledIdsBefore(agentId, kept.id)).toEqual([finished.id]);
	});

	it('stores a manual comparison with no cap by default', async () => {
		const { agentId } = await newAgent();
		const row = await comparisons.create({
			agentId,
			createdBy: owner.id,
			baseline: MODEL,
			models: [CANDIDATE],
			repeats: 1,
			skipped: [],
		});

		expect(row.trigger).toBe('manual');
		expect(row.spendCapUsd).toBeNull();
	});
});
