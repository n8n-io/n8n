import type { ExecutionRedactionServiceProxy, RedactableExecution } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import type { ExecutionStatusSnapshot, StepStatusDetail } from '@n8n/engine';
import { mock } from 'vitest-mock-extended';

import type { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';

import { EngineV2ExecutionStatusService } from '../engine-v2-execution-status.service';
import type { ExecutionIdV2 } from '../execution-id';

const EXECUTION_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa' as ExecutionIdV2;

const step = (overrides: Partial<StepStatusDetail> = {}): StepStatusDetail => ({
	id: 'step-1',
	nodeId: 'trigger-id',
	iteration: 0,
	status: 'completed',
	createdAt: '2026-08-25T10:00:00.000Z',
	updatedAt: '2026-08-25T10:00:01.000Z',
	...overrides,
});

const snapshot = (overrides: Partial<ExecutionStatusSnapshot> = {}): ExecutionStatusSnapshot => ({
	id: EXECUTION_ID,
	workflowId: 'wf-1',
	status: 'running',
	mode: 'manual',
	hostMode: 'manual',
	parent: null,
	createdAt: '2026-08-25T10:00:00.000Z',
	finishedAt: null,
	steps: [step(), step({ id: 'step-2', nodeId: 'http-id', status: 'running' })],
	subExecutions: [],
	...overrides,
});

/** The workflow as it was when the run started, as the data plane stored it. */
const workflow = {
	id: 'wf-1',
	name: 'v2',
	nodes: [
		{ id: 'trigger-id', name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' },
		{ id: 'http-id', name: 'HTTP Request', type: 'n8n-nodes-base.httpRequest' },
	],
	connections: {},
	settings: { redactionPolicy: 'all' },
};

describe('EngineV2ExecutionStatusService', () => {
	const dataPlane = mock<EngineDataPlaneProxyService>();
	const redaction = mock<ExecutionRedactionServiceProxy>();
	const service = new EngineV2ExecutionStatusService(dataPlane, redaction);
	const requester = { user: mock<User>({ id: 'user-1' }), ipAddress: '127.0.0.1', userAgent: 'ua' };

	beforeEach(() => {
		vi.clearAllMocks();
		redaction.processExecution.mockImplementation(async (execution) => execution);
	});

	it('reports the status of each run by node id, and reads no data when no node has a result', async () => {
		dataPlane.getExecutionStatus.mockResolvedValue(snapshot());

		const status = await service.find(EXECUTION_ID, ['wf-1'], ['http-id'], requester);

		expect(dataPlane.getExecutionStatus).toHaveBeenCalledWith(EXECUTION_ID, {
			resultsFor: ['http-id'],
		});
		expect(status).toEqual({
			id: EXECUTION_ID,
			workflowId: 'wf-1',
			status: 'running',
			runDataByNodeId: {
				'trigger-id': [
					{
						startTime: 1787652000000,
						executionTime: 1000,
						executionIndex: 0,
						source: [],
						executionStatus: 'success',
					},
				],
				'http-id': [
					{
						startTime: 1787652000000,
						executionTime: 1000,
						executionIndex: 1,
						source: [],
						executionStatus: 'running',
					},
				],
			},
		});
		expect(redaction.processExecution).not.toHaveBeenCalled();
	});

	it.each([
		['the data plane holds no such execution', undefined, ['wf-1']],
		['the requester cannot read the workflow of the execution', snapshot(), ['wf-2']],
	])('reports nothing when %s', async (_case, found, workflowIds) => {
		dataPlane.getExecutionStatus.mockResolvedValue(found);

		await expect(service.find(EXECUTION_ID, workflowIds, [], requester)).resolves.toBeUndefined();
	});

	it('returns the data of a node only as redaction leaves it for the requester', async () => {
		dataPlane.getExecutionStatus.mockResolvedValue(
			snapshot({
				steps: [step(), step({ id: 'step-2', nodeId: 'http-id' })],
				results: {
					workflow,
					steps: [
						{
							id: 'step-2',
							outputs: [[{ json: { token: 'secret' } }]],
							outputSources: null,
							error: null,
						},
					],
				},
			}),
		);
		let seen: RedactableExecution | undefined;
		redaction.processExecution.mockImplementation(async (execution) => {
			seen = structuredClone(execution);
			// A copy, as redaction returns when it must not change the original.
			const redacted = structuredClone(execution);
			for (const task of redacted.data.resultData.runData?.['HTTP Request'] ?? []) {
				task.data = { main: [[{ json: {}, redaction: { redacted: true, reason: 'test' } }]] };
			}
			return redacted;
		});

		const status = await service.find(EXECUTION_ID, ['wf-1'], ['http-id'], requester);

		// Redaction reads the run of the node under its name, with the mode and
		// the workflow of the run, and nothing of the other nodes.
		expect(seen).toMatchObject({
			id: EXECUTION_ID,
			workflowId: 'wf-1',
			mode: 'manual',
			workflowData: { nodes: workflow.nodes, settings: { redactionPolicy: 'all' } },
		});
		expect(seen?.data.resultData.runData).toEqual({
			'HTTP Request': [
				expect.objectContaining({ data: { main: [[{ json: { token: 'secret' } }]] } }),
			],
		});
		expect(redaction.processExecution).toHaveBeenCalledWith(expect.anything(), requester);

		expect(status?.runDataByNodeId['http-id']).toEqual([
			expect.objectContaining({
				executionStatus: 'success',
				data: { main: [[{ json: {}, redaction: { redacted: true, reason: 'test' } }]] },
			}),
		]);
		expect(status?.runDataByNodeId['trigger-id'][0]).not.toHaveProperty('data');
	});

	it('redacts the data of a node whatever its name is', async () => {
		dataPlane.getExecutionStatus.mockResolvedValue(
			snapshot({
				steps: [step({ id: 'step-2', nodeId: 'http-id' })],
				results: {
					workflow: {
						...workflow,
						nodes: [{ id: 'http-id', name: '__proto__', type: 'n8n-nodes-base.httpRequest' }],
					},
					steps: [
						{
							id: 'step-2',
							outputs: [[{ json: { token: 'secret' } }]],
							outputSources: null,
							error: null,
						},
					],
				},
			}),
		);
		// As the redaction strategies do: every node that the run data lists.
		redaction.processExecution.mockImplementation(async (execution) => {
			const runData = execution.data.resultData.runData ?? {};
			for (const name of Object.keys(runData)) {
				for (const task of runData[name]) task.data = { main: [[{ json: {} }]] };
			}
			return execution;
		});

		const status = await service.find(EXECUTION_ID, ['wf-1'], ['http-id'], requester);

		expect(status?.runDataByNodeId['http-id']).toEqual([
			expect.objectContaining({ data: { main: [[{ json: {} }]] } }),
		]);
	});

	it('returns no run of a node when redaction returns none for it', async () => {
		dataPlane.getExecutionStatus.mockResolvedValue(
			snapshot({
				steps: [step({ id: 'step-2', nodeId: 'http-id' })],
				results: {
					workflow,
					steps: [
						{
							id: 'step-2',
							outputs: [[{ json: { token: 'secret' } }]],
							outputSources: null,
							error: null,
						},
					],
				},
			}),
		);
		redaction.processExecution.mockImplementation(async (execution) => ({
			...execution,
			data: { ...execution.data, resultData: { runData: {} } },
		}));

		const status = await service.find(EXECUTION_ID, ['wf-1'], ['http-id'], requester);

		expect(status?.runDataByNodeId['http-id']).toEqual([]);
	});

	it('returns no data for a node that the workflow of the run does not hold', async () => {
		dataPlane.getExecutionStatus.mockResolvedValue(
			snapshot({
				steps: [step({ id: 'step-9', nodeId: 'gone-id' })],
				results: {
					workflow,
					steps: [
						{
							id: 'step-9',
							outputs: [[{ json: { token: 'secret' } }]],
							outputSources: null,
							error: null,
						},
						// A result of a step that the status does not report.
						{
							id: 'step-unknown',
							outputs: [[{ json: { token: 'secret' } }]],
							outputSources: null,
							error: null,
						},
					],
				},
			}),
		);

		const status = await service.find(EXECUTION_ID, ['wf-1'], ['gone-id'], requester);

		expect(status?.runDataByNodeId['gone-id']).toEqual([
			{
				startTime: 1787652000000,
				executionTime: 1000,
				executionIndex: 0,
				source: [],
				executionStatus: 'success',
			},
		]);
		expect(redaction.processExecution).not.toHaveBeenCalled();
	});

	it('returns no data when the workflow of the run cannot be read', async () => {
		dataPlane.getExecutionStatus.mockResolvedValue(
			snapshot({
				steps: [step()],
				results: {
					workflow: { id: 'wf-1' },
					steps: [
						{
							id: 'step-1',
							outputs: [[{ json: { token: 'secret' } }]],
							outputSources: null,
							error: null,
						},
					],
				},
			}),
		);

		const status = await service.find(EXECUTION_ID, ['wf-1'], ['trigger-id'], requester);

		expect(status?.runDataByNodeId['trigger-id'][0]).not.toHaveProperty('data');
		expect(redaction.processExecution).not.toHaveBeenCalled();
	});
});
