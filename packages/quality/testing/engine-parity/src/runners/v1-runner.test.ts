import { describe, expect, it } from 'vitest';

import { handWrittenCases } from '../fixtures/hand-written';
import { toParityCase } from '../grammar/arbitrary';
import { normalize } from '../oracle/normalize';
import { V1Runner } from './v1-runner';

describe('V1Runner', () => {
	const runner = new V1Runner();

	async function run(name: string) {
		const parityCase = handWrittenCases[name];
		return normalize(await runner.run(parityCase), parityCase);
	}

	it('feeds the trigger items forward and resolves references', async () => {
		const outcome = await run('linear pipeline with references');

		expect(outcome?.status).toBe('success');
		expect(outcome?.terminal).toEqual([{ c: 's-a-b-c', fromA: 's-a' }]);
	});

	it('runs a node on each item that Split Out makes', async () => {
		const outcome = await run('split out into a set');

		expect(outcome?.status).toBe('success');
		expect(outcome?.terminal).toEqual([{ marked: '1!' }, { marked: '2!' }, { marked: '3!' }]);
	});

	it('routes items through both If branches into the Merge', async () => {
		const outcome = await run('if into merge');

		expect(outcome?.status).toBe('success');
		expect(outcome?.terminal).toEqual([{ size: 'big' }, { size: 'big' }, { size: 'small' }]);
	});

	it('reports the failing node and the error class', async () => {
		const outcome = await run('reference to a node that does not exist');

		expect(outcome?.status).toBe('error');
		expect(outcome?.error).toEqual({ node: 'A', class: 'NodeOperationError' });
	});

	it('counts only the done output of a trailing loop as terminal', async () => {
		const { ir } = handWrittenCases['loop over items'];
		const parityCase = toParityCase({
			...ir,
			nodes: ir.nodes.filter((node) => node.key !== 'After'),
			edges: ir.edges.filter((edge) => edge.to !== 'After'),
		});

		const outcome = normalize(await runner.run(parityCase), parityCase);

		expect(outcome?.terminal).toEqual([{ pass: '0' }, { pass: '1' }, { pass: '2' }]);
	});

	it('runs a loop once for each batch', async () => {
		const outcome = await run('loop over items');

		expect(outcome?.nodes.Body).toHaveLength(3);
		expect(outcome?.terminal).toEqual([{ ran: 'yes' }, { ran: 'yes' }, { ran: 'yes' }]);
	});

	it('runs Code nodes in process', async () => {
		const outcome = await run('code node, each item');

		expect(outcome?.terminal).toEqual([
			{ n: 1, doubled: 2, first: 1 },
			{ n: 2, doubled: 4, first: 1 },
		]);
	});

	it('runs sub-workflows from the case', async () => {
		const outcome = await run('sub-workflow');

		expect(outcome?.nodes.Call[0].outputs).toEqual([[{ fromSubWorkflow: 'ada' }]]);
	});

	function withChild(name: string) {
		const parent = handWrittenCases['sub-workflow'].ir;
		const child = handWrittenCases[name].ir;
		return toParityCase({
			...parent,
			triggerItems: child.triggerItems,
			subWorkflows: {
				'sub-1': {
					...child,
					triggers: [{ ...child.triggers[0], catalogId: 'trigger.executeWorkflow' }],
				},
			},
		});
	}

	it('traces all split items back to the same parent input', async () => {
		const parityCase = withChild('split out into a set');
		const outcome = normalize(await runner.run(parityCase), parityCase);

		expect(outcome?.nodes.Call[0].pairedItem).toEqual([[{ item: 0 }, { item: 0 }, { item: 0 }]]);
	});

	it('reports a child Code error without a node as an operational error', async () => {
		const parityCase = withChild('code node, each item');
		const code = parityCase.subWorkflows['sub-1'].nodes.find((node) => node.name === 'Code');
		if (!code) throw new Error('Missing Code node');
		code.parameters.jsCode = 'throw new Error("child failed");';
		const raw = await runner.run(parityCase);

		expect(normalize(raw, parityCase)?.error).toEqual({ node: 'Call', class: 'OperationalError' });
	});

	it('keeps the child node and execution details on a node error', async () => {
		const parityCase = withChild('reference to a node that does not exist');
		const raw = await runner.run(parityCase);

		expect(normalize(raw, parityCase)?.error).toEqual({
			node: 'Call',
			class: 'NodeOperationError',
		});
		expect(raw).toMatchObject({
			error: { node: { name: 'A' }, workflowId: 'sub-1', executionId: expect.any(String) },
		});
	});
});
