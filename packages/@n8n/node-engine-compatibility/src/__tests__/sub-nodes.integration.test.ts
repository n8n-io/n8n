import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
	acceptanceRuntime,
	converter,
	mainTo,
	makeRunWorkflow,
	TRIGGER,
} from './acceptance-fixtures';
import { v1Workflow } from './fixtures';
import { toV1RunExecutionData } from '../v1-execution-read';

const noOp = (id: string, name: string) => ({ id, name, type: 'n8n-nodes-base.noOp' });

describe('AI sub-nodes (integration)', () => {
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

	it('completes an execution whose graph holds a tool node without edges, and creates no step for the tool', async () => {
		const graph = converter.convert(
			v1Workflow(
				[
					TRIGGER,
					noOp('root', 'Root'),
					noOp('after', 'After'),
					noOp('tool', 'Tool'),
					noOp('model', 'Model'),
				],
				{
					'When clicking Execute': mainTo('Root'),
					Root: mainTo('After'),
					Tool: { ai_tool: [[{ node: 'Root', type: 'ai_tool', index: 0 }]] },
					Model: { ai_languageModel: [[{ node: 'Root', type: 'ai_languageModel', index: 0 }]] },
				},
			),
		);
		expect(graph.nodes.map(({ id }) => id)).toContain('tool');

		const { execution, steps, view, byNode } = await runWorkflow(graph, [[{ json: {} }]]);

		expect(execution.status).toBe('completed');
		expect(steps.map(({ nodeId }) => nodeId).sort()).toEqual(['after', 'root', 'trigger']);
		for (const step of steps) expect(step.status).toBe('completed');
		expect(byNode('tool')).toBeUndefined();

		const runExecutionData = toV1RunExecutionData(graph, view.steps ?? []);
		expect(runExecutionData.resultData.lastNodeExecuted).toBe('After');
		expect(Object.keys(runExecutionData.resultData.runData).sort()).toEqual([
			'After',
			'Root',
			'When clicking Execute',
		]);
	});
});
