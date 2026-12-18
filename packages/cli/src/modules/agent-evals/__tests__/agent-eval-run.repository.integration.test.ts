import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { AgentEvalDatasetRepository, AgentEvalRunRepository } from '@n8n/db';
import { Container } from '@n8n/di';

import { createAgent } from '@test-integration/db/agents';

// The multi-main sweeps and the final updates race on the same rows, so their
// status criteria run against the real driver here.

let runRepository: AgentEvalRunRepository;
let datasetRepository: AgentEvalDatasetRepository;

async function createDataset(): Promise<string> {
	const project = await createTeamProject();
	const agent = await createAgent({ name: 'test agent', projectId: project.id });
	const dataset = await datasetRepository.createDataset({
		name: 'ds',
		agentId: agent.id,
		datasetSource: 'data_table',
		datasetRef: { dataTableId: 'dt-1' },
		columnMapping: { input: 'question' },
	});
	return dataset.id;
}

beforeAll(async () => {
	await testModules.loadModules(['agents']);
	await testDb.init();
	runRepository = Container.get(AgentEvalRunRepository);
	datasetRepository = Container.get(AgentEvalDatasetRepository);
});

beforeEach(async () => {
	await testDb.truncate(['AgentEvalResult', 'AgentEvalRun', 'AgentEvalDataset']);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('AgentEvalRunRepository (integration)', () => {
	describe('after a sweep ended a run that its main still runs', () => {
		it.each([
			['completed', async (id: string) => await runRepository.markAsCompleted(id, { total: 1 })],
			['cancelled', async (id: string) => await runRepository.markAsCancelled(id)],
			['errored', async (id: string) => await runRepository.markAsError(id, 'timeout')],
		])('keeps the interrupted error when the runner marks it %s', async (_case, settle) => {
			const datasetId = await createDataset();
			const run = await runRepository.createRun({ datasetId, runningInstanceId: 'main-a' });
			await runRepository.markAsRunning(run.id, 'main-a');
			// `main-a` lapsed from the registry for a moment.
			await runRepository.markIncompleteAsErrorExceptInstances(['main-b']);

			await settle(run.id);

			const stored = await runRepository.findById(run.id);
			expect(stored).toMatchObject({ status: 'error', errorCode: 'interrupted' });
		});
	});

	it('still settles a run that no sweep ended', async () => {
		const datasetId = await createDataset();
		const run = await runRepository.createRun({ datasetId, runningInstanceId: 'main-a' });
		await runRepository.markAsRunning(run.id, 'main-a');

		await runRepository.markAsCompleted(run.id, { total: 1 });

		expect(await runRepository.findById(run.id)).toMatchObject({
			status: 'completed',
			errorCode: null,
			runningInstanceId: null,
		});
	});

	it('marks a run errored when seeding fails while it is still new', async () => {
		const datasetId = await createDataset();
		const run = await runRepository.createRun({ datasetId, runningInstanceId: 'main-a' });

		await runRepository.markAsError(run.id, 'seed_failed');

		expect(await runRepository.findById(run.id)).toMatchObject({
			status: 'error',
			errorCode: 'seed_failed',
		});
	});

	// A main that stops between `createRun` and `markAsRunning` leaves a `new` run.
	it('ends the new runs of a main that is gone', async () => {
		const datasetId = await createDataset();
		const orphan = await runRepository.createRun({ datasetId, runningInstanceId: 'main-a' });
		const live = await runRepository.createRun({ datasetId, runningInstanceId: 'main-b' });

		const result = await runRepository.markIncompleteAsErrorExceptInstances(['main-b']);

		expect(result.affected).toBe(1);
		expect(await runRepository.findById(orphan.id)).toMatchObject({
			status: 'error',
			errorCode: 'interrupted',
		});
		expect(await runRepository.findById(live.id)).toMatchObject({ status: 'new' });
	});

	it('ends the new runs of this main at its startup', async () => {
		const datasetId = await createDataset();
		const own = await runRepository.createRun({ datasetId, runningInstanceId: 'main-a' });
		const other = await runRepository.createRun({ datasetId, runningInstanceId: 'main-b' });

		await runRepository.markIncompleteAsErrorForInstance('main-a');

		expect(await runRepository.findById(own.id)).toMatchObject({ status: 'error' });
		expect(await runRepository.findById(other.id)).toMatchObject({ status: 'new' });
	});
});
