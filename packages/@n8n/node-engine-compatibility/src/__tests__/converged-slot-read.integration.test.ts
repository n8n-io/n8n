import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
	acceptanceRuntime,
	converter,
	makeRunWorkflow,
	mainTo,
	setNode,
	TRIGGER,
} from './acceptance-fixtures';
import { v1Workflow } from './fixtures';
import { toV1RunExecutionData } from '../v1-execution-read';

let container: StartedPostgreSqlContainer;
const engine = acceptanceRuntime();
beforeAll(async () => {
	container = await new PostgreSqlContainer('postgres:18-alpine').start();
	await engine.start(container.getConnectionUri());
}, 120_000);
afterAll(async () => {
	await engine.stop();
	if (container) await container.stop();
});
const runWorkflow = makeRunWorkflow(() => engine);

const split = (id: string, name: string, field: string, y: number) =>
	({
		id,
		name,
		type: 'n8n-nodes-base.splitOut',
		typeVersion: 1,
		position: [200, y],
		parameters: { fieldToSplitOut: field, options: {} },
	}) as never;

/** Runs Zed and Alpha into one slot of C on a real engine and reads C back. */
async function readC(trigger: Record<string, unknown>) {
	const graph = converter.convert(
		v1Workflow(
			[
				TRIGGER,
				// "Zed" sits above "Alpha" on the canvas, so its items come first.
				split('zed', 'Zed', 'z', 200),
				split('alpha', 'Alpha', 'a', 400),
				setNode('c', 'C', [{ name: 'got', value: '={{ $json.z ?? $json.a }}', type: 'number' }]),
			],
			{
				'When clicking Execute': {
					main: [
						[
							{ node: 'Alpha', type: 'main' as const, index: 0 },
							{ node: 'Zed', type: 'main' as const, index: 0 },
						],
					],
				},
				Alpha: mainTo('C'),
				Zed: mainTo('C'),
			},
		),
	);
	const { execution, view } = await runWorkflow(graph, [[{ json: trigger as never }]]);
	const runs = toV1RunExecutionData(graph, view.steps ?? []).resultData.runData.C ?? [];
	return {
		status: execution.status,
		runs: runs.map((task) => ({
			got: (task.data?.main[0] ?? []).map((item) => item.json.got),
			sourceNodes: task.source.map((source) => source?.previousNode),
		})),
	};
}

describe('read path of a converged slot on a real engine', () => {
	it('concatenates in canvas order and names the first live edge as the source', async () => {
		expect(await readC({ z: [10, 11], a: [20] })).toMatchObject({
			status: 'completed',
			runs: [{ got: [10, 11, 20], sourceNodes: ['Zed'] }],
		});
	});

	it('names the first edge that sent items when the first edge sent none', async () => {
		expect(await readC({ z: [], a: [20] })).toMatchObject({
			status: 'completed',
			runs: [{ got: [20], sourceNodes: ['Alpha'] }],
		});
	});

	// Needs the `inputSources` that cet-1280-spike-a (9e6821a0b00) adds. worker-5
	// observed these values on that branch on 2026-11-26.
	it.todo(
		'reports every live edge in engine order: [[Zed, Alpha]], and none for a dead first edge (needs cet-1280-spike-a)',
	);
});
