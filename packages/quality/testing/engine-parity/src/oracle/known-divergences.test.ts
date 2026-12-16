import { expect, it } from 'vitest';

import { handWrittenCases } from '../fixtures/hand-written';
import { toParityCase } from '../grammar/arbitrary';
import { ruleSets } from '../grammar/rules';
import { checkCase } from '../parity';
import type { EngineRunner } from '../runners/runner';

function branchingCall() {
	const ir = structuredClone(handWrittenCases['sub-workflow'].ir);
	const branch = handWrittenCases['if into merge'].ir;
	const sub = ir.subWorkflows!['sub-1'];
	// Remove the merge so that both Set nodes return items to the caller.
	sub.nodes = branch.nodes.filter((node) => node.key !== 'Join');
	sub.edges = branch.edges
		.filter((edge) => edge.to !== 'Join')
		.map((edge) =>
			edge.from === branch.firedTrigger ? { ...edge, from: sub.firedTrigger } : edge,
		);
	ir.triggerItems = branch.triggerItems;
	ir.nodes = ir.nodes.filter((node) => node.key === 'Call');
	ir.edges = ir.edges.filter((edge) => edge.to === 'Call');
	return ir;
}

function runner(
	name: EngineRunner['name'],
	sizes: string[],
	downstream = false,
	output = 0,
): EngineRunner {
	return {
		name,
		async start() {},
		async stop() {},
		async run() {
			const items = sizes.map((size) => ({ json: { size } }));
			const task = {
				startTime: 0,
				executionTime: 0,
				executionIndex: 1,
				source: [],
				data: { main: output === 0 ? [items] : [[], items] },
			};
			const runData = { Call: [task], ...(downstream ? { After: [task] } : {}) };
			return { kind: 'ran', status: 'success', runData };
		},
	};
}

const runners = { v1: runner('v1', ['small']), v2: runner('v2', ['big', 'big', 'small']) };

it('recognizes a last If with items on its unconnected output', async () => {
	const ir = branchingCall();
	const child = ir.subWorkflows!['sub-1'];
	child.edges = child.edges.filter((edge) => edge.out !== 1);
	child.nodes = child.nodes.filter((node) => node.key !== 'Small');
	const result = await checkCase(
		toParityCase(ir),
		{ v1: runner('v1', ['small'], false, 1), v2: runner('v2', []) },
		ruleSets.subWorkflows,
	);
	expect(result.known).toEqual(['SUB_WORKFLOW_TERMINALS']);
	expect(result.failures).toEqual([]);
});

it('recognizes the v1 wrapper only for a child expression error at the same call', async () => {
	const failed = (name: EngineRunner['name'], error: string): EngineRunner => ({
		...runner(name, []),
		async run() {
			return {
				kind: 'ran',
				status: 'error',
				lastNodeExecuted: 'Call',
				error: { name: error },
				runData: {},
			};
		},
	});
	const check = async (error: string) =>
		await checkCase(
			toParityCase(branchingCall()),
			{ v1: failed('v1', 'NodeOperationError'), v2: failed('v2', error) },
			ruleSets.subWorkflows,
		);
	expect((await check('ExpressionError')).known).toEqual(['SUB_WORKFLOW_EXPRESSION_ERROR']);
	expect((await check('TypeError')).verdict).toBe('fail');
});

it('counts the extra items from both child terminals once for the call and its terminal output', async () => {
	const result = await checkCase(toParityCase(branchingCall()), runners, ruleSets.subWorkflows);

	expect(result.known).toEqual(['SUB_WORKFLOW_TERMINALS']);
	expect(result.verdict).toBe('pass');
});

it('reports a missing v1 item even when v2 returns more items', async () => {
	const result = await checkCase(
		toParityCase(branchingCall()),
		{ ...runners, v2: runner('v2', ['big', 'big']) },
		ruleSets.subWorkflows,
	);

	expect(result.failures.map((diff) => diff.kind)).toEqual(['terminal', 'items']);
});

it('ignores a disconnected child terminal when it counts branches', async () => {
	const ir = branchingCall();
	const sub = ir.subWorkflows!['sub-1'];
	sub.edges = sub.edges.filter((edge) => edge.to !== 'Small');
	const result = await checkCase(toParityCase(ir), runners, ruleSets.subWorkflows);

	expect(result.failures.map((diff) => diff.kind)).toEqual(['terminal', 'items']);
});

it('reports extra items downstream of the call', async () => {
	const ir = branchingCall();
	const parent = handWrittenCases['sub-workflow'].ir;
	const result = await checkCase(
		toParityCase({ ...ir, nodes: parent.nodes, edges: parent.edges }),
		{ v1: runner('v1', ['small'], true), v2: runner('v2', ['big', 'small'], true) },
		ruleSets.subWorkflows,
	);

	expect(result.known).toEqual(['SUB_WORKFLOW_TERMINALS']);
	expect(result.failures).toMatchObject([{ kind: 'terminal' }, { kind: 'items', node: 'After' }]);
});
