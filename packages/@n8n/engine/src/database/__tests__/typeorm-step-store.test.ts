import { In, type Repository } from '@n8n/typeorm';
import { describe, expect, it, vi } from 'vitest';

import { UnexpectedError } from '../../common';
import type { StepKind } from '../../execution/execution.types';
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

		expect(step).toEqual({ ...recordFields, kind: 'graph' });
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
	])('rejects a spawned row without its $missing', async ({ columns }) => {
		const store = storeReturning(row({ kind: 'spawned', ...columns }));

		const load = store.loadStep('step-1');

		await expect(load).rejects.toThrow(UnexpectedError);
		await expect(load).rejects.toThrow(
			'step step-1 is a spawned step without a declaring step, round and position',
		);
	});

	it('rejects a row with an unknown kind', async () => {
		const store = storeReturning(
			row({ kind: 'other' as StepKind, declaringStepId: 'agent-step', round: 2, position: 3 }),
		);

		const load = store.loadStep('step-1');

		await expect(load).rejects.toThrow(UnexpectedError);
		await expect(load).rejects.toThrow('step step-1 has an unknown kind: other');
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

			expect(await read(store)).toEqual([{ ...recordFields, kind: 'graph' }]);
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
			'tool@0': { ...recordFields, kind: 'graph' },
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
