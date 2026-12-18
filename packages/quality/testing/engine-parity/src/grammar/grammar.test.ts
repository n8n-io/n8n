import { checkEngineV2Eligibility } from '@n8n/workflow-engine-check';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { toSdkCode } from '../compile/to-sdk';
import { generatedCaseArb, parityCaseArb, toIr } from './arbitrary';
import { getEntry, outputCount } from './catalog';
import { blockSize, lowerBlock, newLowerState } from './combinators';
import type { Block } from './combinators';
import type { ParityCase } from './ir';
import { ruleSets } from './rules';

const sample = (name: string, seed = 42, numRuns = 100) =>
	fc.sample(parityCaseArb(ruleSets[name]), { seed, numRuns });

function portsInRange({ ir }: ParityCase): boolean {
	const nodes = new Map([...ir.triggers, ...ir.nodes].map((irNode) => [irNode.key, irNode]));
	return ir.edges.every((edge) => {
		const from = nodes.get(edge.from);
		const to = nodes.get(edge.to);
		if (!from || !to) return false;
		const outputs =
			outputCount(getEntry(from.catalogId), from.params) + (from.flags?.onError ? 1 : 0);
		const inputs = getEntry(to.catalogId).inputs;
		return edge.out >= 0 && edge.out < outputs && edge.in >= 0 && edge.in < inputs;
	});
}

/** The nodes that reach `key` along the edges. With `forward`, the nodes that `key` reaches. */
function reachable(key: string, ir: ParityCase['ir'], forward: boolean): Set<string> {
	const found = new Set<string>();
	const queue = [key];
	while (queue.length > 0) {
		const current = queue.shift()!;
		for (const edge of ir.edges) {
			const [here, next] = forward ? [edge.from, edge.to] : [edge.to, edge.from];
			if (here === current && !found.has(next)) {
				found.add(next);
				queue.push(next);
			}
		}
	}
	return found;
}

function referencedNodes(params: unknown): string[] {
	return [...JSON.stringify(params).matchAll(/\$\(\\"([^\\]+)\\"\)/g)].map((match) => match[1]);
}

describe('grammar', () => {
	it('compiles the error handler on the output after the regular outputs', () => {
		const cases = sample('errorOutputs');
		expect(cases.every(portsInRange)).toBe(true);
		let handlers = 0;
		for (const { ir, workflow } of cases) {
			for (const node of ir.nodes.filter(({ via }) => via === 'errorOutput')) {
				const compiled = workflow.nodes.find(({ name }) => name === node.key);
				expect(compiled?.onError).toBe('continueErrorOutput');
				const port = outputCount(getEntry(node.catalogId), node.params);
				const handler = ir.edges.find((edge) => edge.from === node.key && edge.out === port);
				if (!handler) continue;
				handlers++;
				expect(workflow.connections[node.key].main[port]?.[0].node).toBe(handler.to);
			}
		}
		expect(handlers).toBeGreaterThan(0);
	});

	it('gives the same workflow JSON for the same seed', () => {
		const first = sample('branching', 7, 20).map((parityCase) =>
			JSON.stringify(parityCase.workflow),
		);
		const second = sample('branching', 7, 20).map((parityCase) =>
			JSON.stringify(parityCase.workflow),
		);

		expect(second).toEqual(first);
	});

	it.each(['smoke', 'branching', 'loops', 'code', 'subWorkflows', 'multiTrigger'])(
		'makes eligible workflows with valid ports for the "%s" rule set',
		(name) => {
			const cases = sample(name);
			// The combinators make every shape eligible, so one rejected case is a bug.
			const rejected = cases
				.flatMap((parityCase) => [parityCase.workflow, ...Object.values(parityCase.subWorkflows)])
				.map((workflow) => checkEngineV2Eligibility(workflow))
				.filter((result) => !result.eligible);

			expect(cases.every(portsInRange)).toBe(true);
			expect(rejected).toEqual([]);
		},
	);

	it('does not read a sibling branch at or after plain fan-in', () => {
		const step = { catalogId: 'noOp', params: {} };
		const source: Block = { kind: 'node', node: step };
		const state = newLowerState();
		lowerBlock(
			{
				kind: 'chain',
				blocks: [{ kind: 'fanInPlain', sources: [source, source], target: step }, source],
			},
			{ ends: [{ from: 'Trigger', out: 0 }], upstream: ['Trigger'] },
			state,
		);

		expect(state.nodes[2].upstream).toEqual(['Trigger']);
		expect(state.nodes[3].upstream).toEqual(['Trigger', state.nodes[2].key]);
	});

	it('keeps only shared predecessors after a raw shortcut', () => {
		const value = { $expr: { kind: 'count', source: { kind: 'node', pick: 0.99 } } };
		const step: Block = { kind: 'node', node: { catalogId: 'set.manual', params: { value } } };
		const ir = toIr({
			main: { kind: 'chain', blocks: [step, step, step] },
			extraTriggers: [],
			fired: 0,
			items: [],
			rawEdges: [{ from: 0, out: 0, to: 0.5, in: 0 }],
		});

		expect(ir.nodes[1].params.value).toBe('={{ $("Trigger").all().length }}');
		expect(ir.nodes[2].params.value).toBe('={{ $("Set2").all().length }}');
	});

	it('includes plain fan-in and random edges in full workflows', () => {
		const shapes = sample('full').flatMap(({ ir }) => ir.nodes.map((node) => node.via));

		expect(shapes).toContain('fanInPlain');
		expect(shapes).toContain('rawEdge');
	});

	it.each(['smoke', 'multiTrigger', 'full'])('keeps %s cases within the node limit', (name) => {
		for (const { workflow } of sample(name)) {
			expect(workflow.nodes.length).toBeLessThanOrEqual(ruleSets[name].limits.nodes);
		}
	});

	it('prints branching workflows with Switch nodes as SDK code', () => {
		const cases = sample('branching').filter(({ ir }) =>
			ir.nodes.some((node) => node.via === 'switch'),
		);

		expect(cases.length).toBeGreaterThan(0);
		for (const { ir } of cases) expect(toSdkCode(ir)).toContain('n8n-nodes-base.switch');
	});

	it('always adds at least one extra trigger for multiTrigger', () => {
		for (const { ir } of sample('multiTrigger')) {
			expect(ir.triggers.length).toBeGreaterThan(1);
		}
	});

	it('resolves shared references from the trigger that fires', () => {
		const [generated] = fc.sample(generatedCaseArb(ruleSets.multiTrigger), { seed: 1, numRuns: 1 });
		const value = { $expr: { kind: 'count', source: { kind: 'node', pick: 0 } } };
		const step: Block = { kind: 'node', node: { catalogId: 'set.manual', params: { value } } };
		const ir = toIr({
			...generated,
			main: { kind: 'chain', blocks: [step, step, step] },
			extraTriggers: [{ attach: 0.5 }],
			fired: 1,
		});

		expect(ir.nodes.slice(1).map((node) => node.params.value)).toEqual([
			'={{ $("Trigger 2").all().length }}',
			'={{ $("Trigger 2").all().length }}',
		]);
	});

	it('often attaches extra triggers beyond the first main node', () => {
		const cases = fc.sample(generatedCaseArb(ruleSets.multiTrigger), { seed: 42, numRuns: 500 });
		let shared = 0;
		let later = 0;
		for (const generated of cases) {
			const ir = toIr(generated);
			const main = reachable(ir.triggers[0].key, ir, true);
			if (main.size < 2) continue;
			for (const { key } of ir.triggers.slice(1)) {
				const target = ir.edges.find(({ from }) => from === key)!.to;
				if (!main.has(target)) continue;
				shared++;
				if (target !== ir.nodes[0].key) later++;
			}
		}
		expect(later / shared).toBeGreaterThan(0.3);
	});

	it('fires either trigger about equally often in two-trigger workflows', () => {
		const cases = fc.sample(generatedCaseArb(ruleSets.multiTrigger), { seed: 42, numRuns: 1000 });
		const pairs = cases.filter(({ extraTriggers }) => extraTriggers.length === 1).map(toIr);
		const main = pairs.filter((ir) => ir.firedTrigger === ir.triggers[0].key);
		expect(main.length / pairs.length).toBeGreaterThan(0.4);
		expect(main.length / pairs.length).toBeLessThan(0.6);
	});

	it('requires room for two triggers and one shared node', () => {
		const rules = ruleSets.multiTrigger;
		const withLimit = (nodes: number) =>
			parityCaseArb({ ...rules, limits: { ...rules.limits, nodes } });

		expect(() => withLimit(2)).toThrow('two triggers and a main node');
		const [{ ir }] = fc.sample(withLimit(3), { seed: 42, numRuns: 1 });
		expect(ir.triggers).toHaveLength(2);
		expect(ir.nodes).toHaveLength(1);
		expect(ir.edges.map(({ to }) => to)).toEqual([ir.nodes[0].key, ir.nodes[0].key]);
	});

	it('gives each extra trigger either a private branch or a shared target', () => {
		const fired = new Set<string>();
		for (const { ir, workflow } of sample('multiTrigger')) {
			const [main, ...extras] = ir.triggers;
			const mainNodes = reachable(main.key, ir, true);
			for (const { key } of extras) {
				const targets = ir.edges.filter((edge) => edge.from === key);
				expect(targets).toHaveLength(1);
				if (key === ir.firedTrigger) {
					fired.add(mainNodes.has(targets[0].to) ? 'shared' : 'private');
				}
			}
			const { reasons } = checkEngineV2Eligibility(workflow);
			expect(reasons.map(({ code }) => code)).not.toContain('INPUT_SLOT_CONVERGENCE');
		}
		expect(fired).toEqual(new Set(['shared', 'private']));
	});

	it('counts only the Switch arms that get an output', () => {
		const arm: Block = { kind: 'node', node: { catalogId: 'noOp', params: {} } };
		const block: Block = {
			kind: 'switch',
			node: { catalogId: 'switch.expression', params: { numberOutputs: 2 } },
			cases: [arm, arm, arm, arm],
		};
		const state = newLowerState();
		lowerBlock(block, { ends: [], upstream: [] }, state);

		expect(blockSize(block)).toBe(3);
		expect(blockSize(block)).toBe(state.nodes.length);
	});

	it('uses only the nodes that the rules allow', () => {
		const allowed = new Set(ruleSets.smoke.nodes);
		for (const parityCase of sample('smoke')) {
			for (const irNode of parityCase.ir.nodes) expect(allowed).toContain(irNode.catalogId);
		}
	});

	it('refers to upstream nodes in expressions, and never to a parallel branch', () => {
		let upstreamReferences = 0;
		let nonTriggerReferences = 0;
		for (const { ir } of sample('smoke')) {
			for (const irNode of ir.nodes) {
				const ancestors = reachable(irNode.key, ir, false);
				const descendants = reachable(irNode.key, ir, true);
				for (const name of referencedNodes(irNode.params)) {
					if (ancestors.has(name)) {
						upstreamReferences++;
						if (name !== ir.firedTrigger) nonTriggerReferences++;
					} else {
						expect(name === 'Ghost' || descendants.has(name)).toBe(true);
					}
				}
			}
		}

		expect(upstreamReferences).toBeGreaterThan(0);
		// Most nodes have more than one upstream node, so nodes other than the trigger get a fair part.
		expect(nonTriggerReferences / upstreamReferences).toBeGreaterThanOrEqual(0.2);
	});

	it('uses every combinator that the rules allow', () => {
		const used = new Set<string>();
		const visit = (block: Block | null): void => {
			if (!block) return;
			used.add(block.kind);
			if (block.kind === 'chain') block.blocks.forEach(visit);
			if (block.kind === 'fanOut') block.targets.forEach(visit);
			if (block.kind === 'branch') [block.onTrue, block.onFalse].forEach(visit);
			if (block.kind === 'merge') [block.left, block.right].forEach(visit);
		};
		const generated = fc.sample(generatedCaseArb(ruleSets.smoke), { seed: 42, numRuns: 100 });
		for (const { main } of generated) visit(main);

		for (const combinator of ruleSets.smoke.combinators) expect(used).toContain(combinator);
	});

	it('makes If nodes in both case modes, with the filter in agreement with the node option', () => {
		const modes = new Set<boolean>();
		for (const { ir } of sample('smoke')) {
			for (const irNode of ir.nodes.filter(({ catalogId }) => catalogId === 'if.condition')) {
				const { conditions, options } = irNode.params as {
					conditions: { options: { caseSensitive: boolean } };
					options: { ignoreCase: boolean };
				};
				expect(conditions.options.caseSensitive).toBe(!options.ignoreCase);
				modes.add(conditions.options.caseSensitive);
			}
		}

		expect([...modes].sort()).toEqual([false, true]);
	});

	it('keeps upstream reads but excludes batch input methods in each-item Code nodes', () => {
		const scripts = sample('code')
			.flatMap(({ ir }) => ir.nodes)
			.filter(({ catalogId }) => catalogId === 'code.eachItem')
			.map(({ params }) => params.jsCode)
			.join('\n');

		expect(scripts).toMatch(/\$\(".+"\)\.(first|last|all)\(/);
		expect(scripts).not.toMatch(/\$input\.(first|last|all)\(/);
	});

	it.each(['loops', 'code', 'subWorkflows', 'multiTrigger', 'full'])(
		'makes cases that the SDK can print as code for the "%s" rule set',
		(name) => {
			for (const parityCase of sample(name, 3, 20)) {
				expect(toSdkCode(parityCase.ir)).toContain("workflow('parity'");
			}
		},
	);

	it('gives each Execute Workflow node its own sub-workflow, nested calls included', () => {
		const calls = (parityCase: ParityCase) =>
			[parityCase.ir, ...Object.values(parityCase.ir.subWorkflows ?? {})].flatMap((ir) =>
				ir.nodes.filter((irNode) => irNode.catalogId === 'executeWorkflow'),
			);
		const cases = sample('subWorkflows').filter((parityCase) => calls(parityCase).length > 0);

		expect(cases.length).toBeGreaterThan(0);
		const nested = cases.some((parityCase) =>
			Object.values(parityCase.ir.subWorkflows ?? {}).some((sub) =>
				sub.nodes.some((irNode) => irNode.catalogId === 'executeWorkflow'),
			),
		);
		expect(nested).toBe(true);
		for (const parityCase of cases) {
			for (const irNode of calls(parityCase)) {
				expect(parityCase.subWorkflows[String(irNode.params.workflowId)].id).toBe(
					String(irNode.params.workflowId),
				);
			}
		}
	});
});
