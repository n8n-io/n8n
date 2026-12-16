import { expect, it } from 'vitest';

import { handWrittenCases } from '../fixtures/hand-written';
import { toParityCase } from '../grammar/arbitrary';
import { ruleSets } from '../grammar/rules';
import { checkCase } from '../parity';
import type { EngineRunner } from '../runners/runner';
import { compare } from './compare';
import { matchKnownDivergence } from './known-divergences';
import type { Outcome } from './normalize';

it('recognizes combined runs at and after fan-in but still reports lost items', () => {
	const ir = structuredClone(handWrittenCases['if into merge'].ir);
	ir.nodes = ir.nodes.filter((node) => node.key !== 'Join');
	for (const key of ['Join', 'After']) {
		ir.nodes.push({ key, catalogId: 'noOp', via: 'chain', params: {} });
	}
	for (const edge of ir.edges) edge.in = 0;
	ir.edges.push({ from: 'Join', out: 0, to: 'After', in: 0 });
	const parityCase = toParityCase(ir);
	const outcome = (batches: number[][]): Outcome => {
		const runs = batches.map((batch) => ({
			outputs: [batch.map((n) => ({ n }))],
			pairedItem: [[]],
			failed: false,
		}));
		return { status: 'success', terminal: [], nodes: { Join: runs, After: runs }, runOrder: [] };
	};
	const check = (items: number[]) => {
		const diffs = compare(outcome([[1], [2]]), outcome([items]), parityCase, ruleSets.rawEdges);
		return diffs.map((diff) => matchKnownDivergence(diff, parityCase, diffs) ?? diff.kind);
	};

	expect(check([1, 2])).toEqual(Array(4).fill('INPUT_SLOT_CONVERGENCE'));
	expect(check([1, 3])).toContain('items');
	expect(check([1])).toContain('runCount');
});

it.each(['set.manual', 'set.raw'])(
	'limits fan-in differences to batch fields in %s',
	(catalogId) => {
		const ir = structuredClone(handWrittenCases['if into merge'].ir);
		ir.nodes = ir.nodes.filter((node) => node.key !== 'Join');
		ir.nodes.push({
			key: 'Join',
			catalogId,
			via: 'fanInPlain',
			params:
				catalogId === 'set.raw'
					? {
							jsonOutput:
								'={ "label": "a", "n": {{ JSON.stringify($input.all().length ?? null) }} }',
						}
					: { assignments: { assignments: [{ name: 'n', value: '={{ $input.all().length }}' }] } },
		});
		for (const edge of ir.edges) edge.in = 0;
		const parityCase = toParityCase(ir);
		const outcome = (batches: number[][], label: string): Outcome => {
			const runs = batches.map((batch) => ({
				outputs: [batch.map((n) => ({ n, label }))],
				pairedItem: [[]],
				failed: false,
			}));
			return {
				status: 'success',
				terminal: runs.flatMap((run) => run.outputs[0]),
				nodes: { Join: runs },
				runOrder: [],
			};
		};
		const check = (label: string) => {
			const diffs = compare(
				outcome([[1], [1]], 'a'),
				outcome([[2, 2]], label),
				parityCase,
				ruleSets.rawEdges,
			);
			return diffs.map((diff) => matchKnownDivergence(diff, parityCase, diffs) ?? diff.kind);
		};

		expect(check('a')).toEqual(Array(3).fill('INPUT_SLOT_CONVERGENCE'));
		expect(check('b')).toContain('terminal');
	},
);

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
	downstream?: string[],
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
			const after = downstream?.map((size) => ({ json: { size } }));
			const runData = {
				Call: [task],
				...(after ? { After: [{ ...task, data: { main: [after] } }] } : {}),
			};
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
		{ v1: runner('v1', ['small'], undefined, 1), v2: runner('v2', []) },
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

it('recognizes extra items downstream of the call', async () => {
	const ir = branchingCall();
	const parent = handWrittenCases['sub-workflow'].ir;
	const result = await checkCase(
		toParityCase({ ...ir, nodes: parent.nodes, edges: parent.edges }),
		{ v1: runner('v1', ['small'], ['s']), v2: runner('v2', ['big', 'small'], ['b', 's']) },
		ruleSets.subWorkflows,
	);

	expect(result.known).toEqual(['SUB_WORKFLOW_TERMINALS']);
	expect(result.failures).toEqual([]);
});

it('reports downstream item changes that the extra child output does not explain', async () => {
	const ir = branchingCall();
	const parent = handWrittenCases['sub-workflow'].ir;
	const result = await checkCase(
		toParityCase({ ...ir, nodes: parent.nodes, edges: parent.edges }),
		{ v1: runner('v1', ['small'], ['s']), v2: runner('v2', ['big', 'small'], ['b', 'x']) },
		ruleSets.subWorkflows,
	);

	expect(result.failures).toMatchObject([{ kind: 'terminal' }, { kind: 'items', node: 'After' }]);
});

function nestedCall() {
	const ir = branchingCall();
	const inner = ir.subWorkflows!['sub-1'];
	ir.subWorkflows!['sub-2'] = inner;
	ir.subWorkflows!['sub-1'] = {
		...inner,
		nodes: [
			{ ...ir.nodes[0], key: 'Nested', params: { ...ir.nodes[0].params, workflowId: 'sub-2' } },
		],
		edges: [{ from: inner.firedTrigger, out: 0, to: 'Nested', in: 0 }],
	};

	return toParityCase(ir);
}

it('recognizes a branching child inside a nested call', async () => {
	const result = await checkCase(nestedCall(), runners, ruleSets.subWorkflows);

	expect(result.known).toEqual(['SUB_WORKFLOW_TERMINALS']);
	expect(result.failures).toEqual([]);
});

it('recognizes a second error wrapper only for matching nested failures', async () => {
	const failed = (name: EngineRunner['name'], message: string): EngineRunner => ({
		...runner(name, []),
		async run() {
			return {
				kind: 'ran',
				status: 'error',
				lastNodeExecuted: 'Call',
				error: { name: name === 'v1' ? 'OperationalError' : 'NodeOperationError', message },
				runData: {},
			};
		},
	});
	const check = async (message: string) =>
		await checkCase(
			nestedCall(),
			{ v1: failed('v1', 'Invalid input'), v2: failed('v2', message) },
			ruleSets.subWorkflows,
		);
	expect((await check('Invalid input')).known).toEqual(['NESTED_WORKFLOW_ERROR']);
	expect((await check('Other error')).verdict).toBe('fail');
});

it.each([false, true])(
	'checks a sibling terminal separately (sibling differs: %s)',
	async (differs) => {
		const ir = branchingCall();
		const branch = handWrittenCases['if into merge'].ir;
		const after = handWrittenCases['sub-workflow'].ir.nodes[1];
		ir.nodes.push(branch.nodes[0], after);
		ir.edges = [
			{ from: 'Trigger', out: 0, to: 'If', in: 0 },
			{ from: 'If', out: 0, to: 'Call', in: 0 },
			{ from: 'If', out: 1, to: 'After', in: 0 },
		];
		const result = await checkCase(
			toParityCase(ir),
			{
				v1: runner('v1', ['small'], ['other']),
				v2: runner('v2', ['big', 'small'], differs ? ['other', 'extra'] : ['other']),
			},
			ruleSets.subWorkflows,
		);

		expect(result.known).toEqual(['SUB_WORKFLOW_TERMINALS']);
		expect(result.failures.map(({ kind }) => kind)).toEqual(differs ? ['terminal', 'items'] : []);
	},
);
