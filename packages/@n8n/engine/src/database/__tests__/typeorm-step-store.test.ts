import { In, type Repository } from '@n8n/typeorm';
import { describe, expect, it, vi } from 'vitest';

import { UnexpectedError } from '../../common';
import type { WorkflowStepExecution } from '../entities';
import { TypeOrmStepStore } from '../typeorm-step-store';

/** A full table row, with the columns `StepRecord` does not carry. */
function row(overrides: Partial<WorkflowStepExecution> = {}): WorkflowStepExecution {
	return {
		id: 'step-1',
		executionId: 'exec-1',
		nodeId: 'tool',
		iteration: 0,
		kind: 'graph',
		declaringStepId: null,
		round: null,
		position: null,
		status: 'queued',
		outputs: null,
		outputSources: null,
		error: null,
		waitDeclaration: null,
		waitTill: null,
		resumeCause: null,
		staleAfter: new Date('2026-01-01T00:00:00.000Z'),
		attempt: 1,
		createdAt: new Date('2026-01-01T00:00:00.000Z'),
		updatedAt: new Date('2026-01-01T00:00:00.000Z'),
		...overrides,
	} as WorkflowStepExecution;
}

function storeReturning(stepRow: WorkflowStepExecution): TypeOrmStepStore {
	const repo = { findOne: vi.fn().mockResolvedValue(stepRow) };
	return new TypeOrmStepStore(repo as unknown as Repository<WorkflowStepExecution>);
}

const recordFields = {
	id: 'step-1',
	executionId: 'exec-1',
	nodeId: 'tool',
	iteration: 0,
	status: 'queued',
	outputs: null,
	outputSources: null,
	waitDeclaration: null,
	resumeCause: null,
	attempt: 1,
	error: null,
};

describe('TypeOrmStepStore row mapping', () => {
	it('maps a graph row to the graph kind and only the fields of a step record', async () => {
		const step = await storeReturning(row()).loadStep('step-1');

		expect(step).toEqual({
			...recordFields,
			kind: 'graph',
			declaringStepId: null,
			round: null,
			position: null,
		});
	});

	it('maps a spawned row with its declaring step, round and position', async () => {
		const step = await storeReturning(
			row({ kind: 'spawned', declaringStepId: 'agent-step', round: 2, position: 3 }),
		).loadStep('step-1');

		expect(step).toEqual({
			...recordFields,
			kind: 'spawned',
			declaringStepId: 'agent-step',
			round: 2,
			position: 3,
		});
	});

	it.each([
		{ missing: 'declaringStepId', columns: { declaringStepId: null, round: 2, position: 3 } },
		{ missing: 'round', columns: { declaringStepId: 'agent-step', round: null, position: 3 } },
		{ missing: 'position', columns: { declaringStepId: 'agent-step', round: 2, position: null } },
	])('rejects a recorded row without its $missing', async ({ columns }) => {
		const store = storeReturning(row({ kind: 'recorded', ...columns }));

		const load = store.loadStep('step-1');

		await expect(load).rejects.toThrow(UnexpectedError);
		await expect(load).rejects.toThrow(
			'step step-1 is a recorded step without a declaring step, round and position',
		);
	});

	it.each([
		{
			method: 'loadAllGraphSteps',
			read: async (store: TypeOrmStepStore) => await store.loadAllGraphSteps('exec-1'),
			where: { executionId: 'exec-1', kind: 'graph' },
		},
		{
			method: 'loadGraphStepsByNodeIds',
			read: async (store: TypeOrmStepStore) =>
				await store.loadGraphStepsByNodeIds('exec-1', ['tool']),
			where: { executionId: 'exec-1', kind: 'graph', nodeId: In(['tool']) },
		},
		{
			method: 'loadFailedGraphSteps',
			read: async (store: TypeOrmStepStore) => await store.loadFailedGraphSteps('exec-1'),
			where: { executionId: 'exec-1', kind: 'graph', status: 'failed' },
		},
	])(
		'maps each row that $method reads to only the fields of a step record',
		async ({ read, where }) => {
			const repo = { find: vi.fn().mockResolvedValue([row()]) };
			const store = new TypeOrmStepStore(repo as unknown as Repository<WorkflowStepExecution>);

			expect(await read(store)).toEqual([
				{ ...recordFields, kind: 'graph', declaringStepId: null, round: null, position: null },
			]);
			expect(repo.find).toHaveBeenCalledWith(expect.objectContaining({ where }));
		},
	);

	it('checks for failed steps among the graph steps only', async () => {
		const repo = { exists: vi.fn().mockResolvedValue(true) };
		const store = new TypeOrmStepStore(repo as unknown as Repository<WorkflowStepExecution>);

		expect(await store.hasFailedGraphSteps('exec-1')).toBe(true);
		expect(repo.exists).toHaveBeenCalledWith({
			where: { executionId: 'exec-1', kind: 'graph', status: 'failed' },
		});
	});

	it('reads the waiting steps of every kind and maps a spawned row with its kind columns', async () => {
		const repo = {
			find: vi
				.fn()
				.mockResolvedValue([
					row({ kind: 'spawned', declaringStepId: 'agent-step', round: 2, position: 3 }),
				]),
		};
		const store = new TypeOrmStepStore(repo as unknown as Repository<WorkflowStepExecution>);

		const steps = await store.loadWaitingSteps('exec-1');

		expect(repo.find).toHaveBeenCalledWith({ where: { executionId: 'exec-1', status: 'waiting' } });
		expect(steps).toEqual([
			{
				...recordFields,
				kind: 'spawned',
				declaringStepId: 'agent-step',
				round: 2,
				position: 3,
			},
		]);
	});

	it('keys the graph steps that loadGraphStepsByKeys reads by step key, as step records', async () => {
		const query = {
			where: vi.fn().mockReturnThis(),
			andWhere: vi.fn().mockReturnThis(),
			getMany: vi.fn().mockResolvedValue([row()]),
		};
		const repo = { createQueryBuilder: vi.fn().mockReturnValue(query) };
		const store = new TypeOrmStepStore(repo as unknown as Repository<WorkflowStepExecution>);

		const steps = await store.loadGraphStepsByKeys('exec-1', [{ nodeId: 'tool', iteration: 0 }]);

		expect(query.andWhere).toHaveBeenCalledWith("step.kind = 'graph'");
		expect(steps).toEqual({
			'tool@0': {
				...recordFields,
				kind: 'graph',
				declaringStepId: null,
				round: null,
				position: null,
			},
		});
	});

	it.each([
		{
			method: 'loadGraphStepSummariesByKeys',
			read: async (store: TypeOrmStepStore) =>
				await store.loadGraphStepSummariesByKeys('exec-1', [{ nodeId: 'tool', iteration: 0 }]),
		},
		{
			method: 'loadLatestGraphStepSummaries',
			read: async (store: TypeOrmStepStore) =>
				await store.loadLatestGraphStepSummaries('exec-1', ['tool']),
		},
	])('reads the summaries that $method returns from the graph steps only', async ({ read }) => {
		const summary = {
			id: 'step-1',
			nodeId: 'tool',
			iteration: 0,
			status: 'completed',
			filledOutputSlots: [true],
		};
		const query = {
			distinctOn: vi.fn().mockReturnThis(),
			select: vi.fn().mockReturnThis(),
			addSelect: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			andWhere: vi.fn().mockReturnThis(),
			orderBy: vi.fn().mockReturnThis(),
			addOrderBy: vi.fn().mockReturnThis(),
			getRawMany: vi.fn().mockResolvedValue([summary]),
		};
		const repo = { createQueryBuilder: vi.fn().mockReturnValue(query) };
		const store = new TypeOrmStepStore(repo as unknown as Repository<WorkflowStepExecution>);

		expect(Object.values(await read(store))).toEqual([summary]);
		expect(query.andWhere).toHaveBeenCalledWith("step.kind = 'graph'");
	});

	it('counts the settled steps among the graph steps only', async () => {
		const repo = { count: vi.fn().mockResolvedValue(4) };
		const store = new TypeOrmStepStore(repo as unknown as Repository<WorkflowStepExecution>);

		expect(await store.countSettledGraphSteps('exec-1')).toBe(4);
		expect(repo.count).toHaveBeenCalledWith({
			where: {
				executionId: 'exec-1',
				kind: 'graph',
				status: In(['completed', 'failed', 'skipped', 'cancelled']),
			},
		});
	});

	it('reads back the kind columns when it claims a spawned step', async () => {
		const query = {
			update: vi.fn().mockReturnThis(),
			set: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			andWhere: vi.fn().mockReturnThis(),
			returning: vi.fn().mockReturnThis(),
			execute: vi.fn().mockResolvedValue({
				raw: [
					{
						id: 'step-1',
						execution_id: 'exec-1',
						node_id: 'tool',
						iteration: 0,
						kind: 'spawned',
						declaring_step_id: 'agent-step',
						round: 2,
						position: 3,
						wait_declaration: null,
						resume_cause: null,
						attempt: 1,
					},
				],
			}),
		};
		const manager = {
			query: vi.fn().mockResolvedValue([{ id: 'exec-1' }]),
			createQueryBuilder: vi.fn().mockReturnValue(query),
		};
		const repo = {
			manager: {
				transaction: vi.fn(
					async (work: (m: typeof manager) => Promise<unknown>) => await work(manager),
				),
			},
		};
		const store = new TypeOrmStepStore(repo as unknown as Repository<WorkflowStepExecution>);

		expect(await store.claimStep('step-1')).toMatchObject({
			id: 'step-1',
			executionId: 'exec-1',
			status: 'running',
			kind: 'spawned',
			declaringStepId: 'agent-step',
			round: 2,
			position: 3,
		});
		expect(query.returning).toHaveBeenCalledWith(
			expect.arrayContaining(['kind', 'declaringStepId', 'round', 'position']),
		);
	});
});

describe('TypeOrmStepStore recorded runs', () => {
	const outputs = [[{ json: { ok: true } }]];
	const runs = [
		{ nodeId: 'model', outputs: [[{ json: { response: 'hi' } }]] },
		{ nodeId: 'memory', outputs: [[{ json: { history: [] } }]] },
	];

	function recordingStore({
		lockedRows = [{ id: 'exec-1', status: 'running' }],
		declaringRows = [{ execution_id: 'exec-1', iteration: 3 }],
	}: {
		lockedRows?: Array<Record<string, string>>;
		declaringRows?: Array<{ execution_id: string; iteration: number }>;
	} = {}) {
		const updateQuery = {
			update: vi.fn().mockReturnThis(),
			set: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			returning: vi.fn().mockReturnThis(),
			execute: vi.fn().mockResolvedValue({ raw: declaringRows }),
		};
		const insertQuery = {
			insert: vi.fn().mockReturnThis(),
			into: vi.fn().mockReturnThis(),
			values: vi.fn().mockReturnThis(),
			execute: vi.fn().mockResolvedValue({}),
		};
		const manager = {
			query: vi.fn().mockResolvedValue(lockedRows),
			update: vi.fn().mockResolvedValue({ affected: 1 }),
			createQueryBuilder: vi.fn().mockReturnValueOnce(updateQuery).mockReturnValueOnce(insertQuery),
		};
		const repo = {
			manager: {
				update: vi.fn().mockResolvedValue({ affected: 1 }),
				transaction: vi.fn(
					async (work: (m: typeof manager) => Promise<unknown>) => await work(manager),
				),
			},
		};
		const store = new TypeOrmStepStore(repo as unknown as Repository<WorkflowStepExecution>);
		return { store, repo, manager, updateQuery, insertQuery };
	}

	function recordedRow(nodeId: string, position: number, runOutputs: unknown) {
		return {
			id: expect.any(String),
			executionId: 'exec-1',
			nodeId,
			iteration: 3,
			kind: 'recorded',
			declaringStepId: 'step-1',
			round: 2,
			position,
			status: 'completed',
			outputs: runOutputs,
			staleAfter: null,
		};
	}

	it('completes the step and writes one completed recorded row for each run, in order', async () => {
		const { store, updateQuery, insertQuery } = recordingStore();

		const recorded = await store.completeStep('step-1', 4, outputs, null, { round: 2, runs });

		expect(recorded).toBe(true);
		expect(updateQuery.set).toHaveBeenCalledWith(
			expect.objectContaining({ outputs, outputSources: null, status: 'completed' }),
		);
		expect(updateQuery.where).toHaveBeenCalledWith({ id: 'step-1', status: 'running', attempt: 4 });
		expect(updateQuery.returning).toHaveBeenCalledWith(['executionId', 'iteration']);
		expect(insertQuery.values).toHaveBeenCalledWith([
			recordedRow('model', 0, runs[0].outputs),
			recordedRow('memory', 1, runs[1].outputs),
		]);
		expect(insertQuery.execute).toHaveBeenCalled();
	});

	it('suspends the step with its wait and writes its recorded rows', async () => {
		const { store, manager, updateQuery, insertQuery } = recordingStore();
		const waitDeclaration = {
			resumeBinding: 'execution' as const,
			resumeAt: '2026-01-02T00:00:00.000Z',
			outputsAtDeadline: outputs,
		};

		const recorded = await store.suspendStep('step-1', 4, waitDeclaration, { round: 2, runs });

		expect(recorded).toBe(true);
		expect(manager.update).not.toHaveBeenCalled();
		expect(updateQuery.set).toHaveBeenCalledWith(
			expect.objectContaining({
				waitDeclaration,
				waitTill: new Date('2026-01-02T00:00:00.000Z'),
				status: 'waiting',
			}),
		);
		expect(updateQuery.where).toHaveBeenCalledWith({ id: 'step-1', status: 'running', attempt: 4 });
		expect(insertQuery.values).toHaveBeenCalledWith([
			recordedRow('model', 0, runs[0].outputs),
			recordedRow('memory', 1, runs[1].outputs),
		]);
	});

	it.each([
		{
			method: 'completeStep',
			write: async (store: TypeOrmStepStore) =>
				await store.completeStep('step-1', 4, outputs, null, { round: 2, runs }),
		},
		{
			method: 'suspendStep',
			write: async (store: TypeOrmStepStore) =>
				await store.suspendStep('step-1', 4, { resumeBinding: 'execution' }, { round: 2, runs }),
		},
	])('$method writes no recorded row when the step is not running', async ({ write }) => {
		const { store, insertQuery } = recordingStore({ declaringRows: [] });

		expect(await write(store)).toBe(false);
		expect(insertQuery.execute).not.toHaveBeenCalled();
	});

	it('writes nothing when the execution of the step does not exist', async () => {
		const { store, manager } = recordingStore({ lockedRows: [] });

		expect(await store.completeStep('step-1', 4, outputs, null, { round: 2, runs })).toBe(false);
		expect(manager.query).toHaveBeenCalledWith(expect.stringContaining('FOR KEY SHARE'), [
			'step-1',
		]);
		expect(manager.createQueryBuilder).not.toHaveBeenCalled();
	});

	it.each([
		{ case: 'no recorded runs', recordedRuns: undefined },
		{ case: 'an empty list of recorded runs', recordedRuns: { round: 0, runs: [] } },
	])('completes the step without a transaction for $case', async ({ recordedRuns }) => {
		const { store, repo } = recordingStore();

		expect(await store.completeStep('step-1', 4, outputs, null, recordedRuns)).toBe(true);
		expect(repo.manager.transaction).not.toHaveBeenCalled();
		expect(repo.manager.update).toHaveBeenCalledWith(
			expect.anything(),
			{ id: 'step-1', status: 'running', attempt: 4 },
			expect.objectContaining({ outputs, outputSources: null, status: 'completed' }),
		);
	});

	it.each([
		{ case: 'no recorded runs', recordedRuns: undefined },
		{ case: 'an empty list of recorded runs', recordedRuns: { round: 0, runs: [] } },
	])('suspends the step without recorded rows for $case', async ({ recordedRuns }) => {
		const { store, manager } = recordingStore();

		expect(await store.suspendStep('step-1', 4, { resumeBinding: 'execution' }, recordedRuns)).toBe(
			true,
		);
		expect(manager.createQueryBuilder).not.toHaveBeenCalled();
		expect(manager.update).toHaveBeenCalledWith(
			expect.anything(),
			{ id: 'step-1', status: 'running', attempt: 4 },
			expect.objectContaining({ status: 'waiting', waitTill: null }),
		);
	});

	it('writes recorded rows in round 0', async () => {
		const { store, insertQuery } = recordingStore();

		expect(await store.completeStep('step-1', 4, outputs, null, { round: 0, runs })).toBe(true);
		expect(insertQuery.values).toHaveBeenCalledWith([
			expect.objectContaining({ round: 0, position: 0 }),
			expect.objectContaining({ round: 0, position: 1 }),
		]);
	});

	it.each([
		{ method: 'completeStep', round: -1 },
		{ method: 'completeStep', round: 1.5 },
		{ method: 'suspendStep', round: -1 },
		{ method: 'suspendStep', round: 1.5 },
	])('$method rejects round $round and writes nothing', async ({ method, round }) => {
		const { store, repo } = recordingStore();

		const write =
			method === 'completeStep'
				? store.completeStep('step-1', 4, outputs, null, { round, runs })
				: store.suspendStep('step-1', 4, { resumeBinding: 'execution' }, { round, runs });

		await expect(write).rejects.toThrow(UnexpectedError);
		await expect(write).rejects.toThrow(
			`step step-1 records sub-node runs in round ${round}; rounds are non-negative integers`,
		);
		expect(repo.manager.transaction).not.toHaveBeenCalled();
		expect(repo.manager.update).not.toHaveBeenCalled();
	});
});
