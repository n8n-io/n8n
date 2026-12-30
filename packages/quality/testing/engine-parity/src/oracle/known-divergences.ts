import { isRecord } from '@n8n/utils/is-record';
import { getChildNodes } from 'n8n-workflow';

import type { IrNode, ParityCase } from '../grammar/ir';
import type { RawOutcome } from '../runners/runner';
import type { Diff } from './compare';
import { canonical } from './normalize';

type Runs = { v1?: RawOutcome; v2?: RawOutcome };

/**
 * An intended gap between the engines. The oracle ignores a difference that
 * matches an entry. Remove the entry in the PR that closes the gap.
 */
export interface KnownDivergence {
	id: string;
	/** The Linear ticket of the gap. */
	linear: string;
	description: string;
	matches(diff: Diff, parityCase: ParityCase, diffs: Diff[], runs?: Runs): boolean;
}

function extraItemsOn(diff: Diff) {
	if (
		diff.level !== 'L2' ||
		diff.kind !== 'items' ||
		diff.run !== 0 ||
		!Array.isArray(diff.v1) ||
		!Array.isArray(diff.v2)
	) {
		return undefined;
	}
	if (diff.v1.length && !diff.v2.length) return 'v1';
	if (diff.v2.length && !diff.v1.length) return 'v2';
	return undefined;
}

function childTerminalItems(
	diff: Diff,
	parityCase: ParityCase,
	call: IrNode,
	seen = new Set<string>(),
): boolean {
	const { ir, subWorkflows } = parityCase;
	if (call.catalogId !== 'executeWorkflow' || call.flags?.disabled) return false;
	const { workflowId, mode } = call.params;
	if (mode !== 'once' || typeof workflowId !== 'string' || seen.has(workflowId)) return false;
	seen.add(workflowId);
	const child = ir.subWorkflows?.[workflowId];
	if (!child || !subWorkflows[workflowId]) return false;

	const reachable = new Set(
		getChildNodes(subWorkflows[workflowId].connections, child.firedTrigger),
	);
	const sources = new Set(child.edges.map((edge) => edge.from));
	const nodes = child.nodes.filter(({ key }) => reachable.has(key));
	if (nodes.some((node) => childTerminalItems(diff, parityCase, node, seen))) return true;
	// If only the unconnected arm gets items, v1 returns them. V2 skips the nonterminal If.
	if (extraItemsOn(diff) === 'v1' && (diff.output === 0 || diff.output === 1)) {
		return nodes.some(
			({ key, catalogId }) =>
				catalogId === 'if.condition' &&
				sources.has(key) &&
				!child.edges.some((edge) => edge.from === key && edge.out === diff.output),
		);
	}
	return (
		diff.output === 0 &&
		extraItemsOn(diff) === 'v2' &&
		nodes.filter(({ key }) => !sources.has(key)).length > 1
	);
}

// The generator splits one top-level field with the default options.
function splitItems(input: unknown[], { fieldToSplitOut: field, include }: IrNode['params']) {
	if (typeof field !== 'string') return [];
	return input.flatMap((encoded) => {
		if (typeof encoded !== 'string') return [];
		const item: unknown = JSON.parse(encoded);
		if (!isRecord(item) || !Object.hasOwn(item, field)) return [];
		const value = item[field];
		const parts: unknown[] =
			value !== null && typeof value === 'object' ? Object.values(value) : [value];
		return parts.map((part) => {
			if (include === 'allOtherFields') return canonical({ ...item, [field]: part });
			if (part !== null && typeof part === 'object') return canonical({ ...part });
			return canonical({ [field]: part });
		});
	});
}

function explainsOutput(sources: Diff[], next: Diff, node: IrNode): boolean {
	const side = extraItemsOn(next);
	if (!side) return false;
	const input: unknown[] = sources.flatMap((change) =>
		extraItemsOn(change) === side ? change[side] : [],
	);
	const output = next[side];
	if (!Array.isArray(output)) return false;

	// Set can change each item but cannot add more items. Disabled nodes pass items through.
	if (!node.flags?.disabled && (node.catalogId === 'set.manual' || node.catalogId === 'set.raw')) {
		return output.length <= input.length;
	}
	// The diffs contain canonical JSON strings. Use each input item at most once.
	const remaining =
		node.catalogId === 'splitOut' && !node.flags?.disabled ? splitItems(input, node.params) : input;
	for (const item of output) {
		const index = remaining.indexOf(item);
		if (index === -1) return false;
		remaining.splice(index, 1);
	}
	return true;
}

function matchesChildTerminals(diff: Diff, parityCase: ParityCase, diffs: Diff[]): boolean {
	if (diff.kind !== 'terminal' && !extraItemsOn(diff)) return false;
	const { nodes, edges } = parityCase.ir;
	const changes = diffs.filter(extraItemsOn);
	const explained = new Set(
		changes.filter((change) => {
			const call = nodes.find((node) => node.key === change.node);
			return call && childTerminalItems(change, parityCase, call);
		}),
	);
	// Follow only outputs with an observed surplus on the same engine.
	for (const source of explained) {
		for (const edge of edges) {
			if (edge.from !== source.node || edge.out !== source.output) continue;
			const target = nodes.find((node) => node.key === edge.to);
			if (!target) continue;
			// Retry the merge when another input becomes explained. Count each edge once.
			const sources =
				target.catalogId === 'merge.append' && !target.flags?.disabled
					? edges
							.filter((input) => input.to === target.key)
							.flatMap((input) =>
								[...explained].filter(
									(change) => change.node === input.from && change.output === input.out,
								),
							)
					: [source];
			for (const next of changes) {
				if (next.node === edge.to && explainsOutput(sources, next, target)) {
					explained.add(next);
				}
			}
		}
	}
	if (diff.kind !== 'terminal') return explained.has(diff);

	// L1 combines all open ports. Match the exact surplus, including duplicate items.
	const terminals = [...explained].filter(
		(change) => !edges.some((edge) => edge.from === change.node && edge.out === change.output),
	);
	if (!terminals.length) return false;
	const matches = (side: 'v1' | 'v2') => {
		const expected = terminals.flatMap((change) => change[side]).sort();
		const actual = diff[side];
		return Array.isArray(actual) && JSON.stringify([...actual].sort()) === JSON.stringify(expected);
	};
	return matches('v1') && matches('v2');
}

export const knownDivergences: KnownDivergence[] = [
	{
		id: 'SUB_WORKFLOW_EXPRESSION_ERROR',
		linear: 'CET-1259',
		description: 'Engine v1 wraps child expression errors. Engine v2 keeps the original class.',
		matches({ kind, node, v1, v2 }, { ir }) {
			return (
				kind === 'errorClass' &&
				isRecord(v1) &&
				isRecord(v2) &&
				v1.node === node &&
				v2.node === node &&
				v1.class === 'NodeOperationError' &&
				v2.class === 'ExpressionError' &&
				ir.nodes.some((entry) => entry.key === node && entry.catalogId === 'executeWorkflow')
			);
		},
	},
	{
		id: 'NESTED_WORKFLOW_ERROR',
		linear: 'CET-1259',
		description: 'Engine v1 wraps a nested node error again at the outer call.',
		matches({ kind, node, v1, v2 }, { ir }, _diffs, runs) {
			if (kind !== 'errorClass' || !isRecord(v1) || !isRecord(v2)) return false;
			if (
				v1.node !== node ||
				v2.node !== node ||
				v1.class !== 'OperationalError' ||
				v2.class !== 'NodeOperationError'
			)
				return false;
			if (runs?.v1?.kind !== 'ran' || runs.v2?.kind !== 'ran') return false;
			const a = runs.v1.error;
			const b = runs.v2.error;
			if (
				!isRecord(a) ||
				!isRecord(b) ||
				typeof a.message !== 'string' ||
				!a.message ||
				a.message !== b.message
			)
				return false;
			const call = ir.nodes.find(
				(entry) => entry.key === node && entry.catalogId === 'executeWorkflow',
			);
			const id = call?.params.workflowId;
			return (
				typeof id === 'string' &&
				ir.subWorkflows?.[id]?.nodes.some((entry) => entry.catalogId === 'executeWorkflow') === true
			);
		},
	},
	{
		id: 'SUB_WORKFLOW_TERMINALS',
		linear: 'CET-1259',
		description: 'Engine v1 returns the last node. Engine v2 combines all sub-workflow terminals.',
		matches: matchesChildTerminals,
	},
];

/** The ID of the first known divergence that matches the difference. */
export function matchKnownDivergence(
	diff: Diff,
	parityCase: ParityCase,
	diffs: Diff[] = [diff],
	runs?: Runs,
): string | undefined {
	return knownDivergences.find((entry) => entry.matches(diff, parityCase, diffs, runs))?.id;
}
