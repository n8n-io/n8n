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
});
