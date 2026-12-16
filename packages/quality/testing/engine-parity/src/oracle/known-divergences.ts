import { isRecord } from '@n8n/utils/is-record';
import { getChildNodes } from 'n8n-workflow';

import type { ParityCase } from '../grammar/ir';
import type { Diff } from './compare';

/**
 * An intended gap between the engines. The oracle ignores a difference that
 * matches an entry. Remove the entry in the PR that closes the gap.
 */
export interface KnownDivergence {
	id: string;
	/** The Linear ticket of the gap. */
	linear: string;
	description: string;
	matches(diff: Diff, parityCase: ParityCase, diffs: Diff[]): boolean;
}

function childTerminalItems(diff: Diff, { ir, subWorkflows }: ParityCase): boolean {
	if (
		diff.level !== 'L2' ||
		diff.kind !== 'items' ||
		diff.run !== 0 ||
		!Array.isArray(diff.v1) ||
		!Array.isArray(diff.v2)
	) {
		return false;
	}

	const call = ir.nodes.find((node) => node.key === diff.node);
	if (call?.catalogId !== 'executeWorkflow' || call.flags?.disabled) return false;
	const { workflowId, mode } = call.params;
	if (mode !== 'once' || typeof workflowId !== 'string') return false;
	const child = ir.subWorkflows?.[workflowId];
	if (!child || !subWorkflows[workflowId]) return false;

	const reachable = new Set(
		getChildNodes(subWorkflows[workflowId].connections, child.firedTrigger),
	);
	const sources = new Set(child.edges.map((edge) => edge.from));
	// If only the unconnected arm gets items, v1 returns them. V2 skips the nonterminal If.
	if (diff.v1.length > 0 && diff.v2.length === 0 && (diff.output === 0 || diff.output === 1)) {
		return child.nodes.some(
			({ key, catalogId }) =>
				catalogId === 'if.condition' &&
				reachable.has(key) &&
				sources.has(key) &&
				!child.edges.some((edge) => edge.from === key && edge.out === diff.output),
		);
	}
	return (
		diff.output === 0 &&
		diff.v1.length === 0 &&
		diff.v2.length > 0 &&
		child.nodes.filter(({ key }) => reachable.has(key) && !sources.has(key)).length > 1
	);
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
		id: 'SUB_WORKFLOW_TERMINALS',
		linear: 'CET-1259',
		description: 'Engine v1 returns the last node. Engine v2 combines all sub-workflow terminals.',
		matches(diff, parityCase, diffs) {
			if (diff.level !== 'L1') return childTerminalItems(diff, parityCase);
			// L1 has no node name. Only ignore a repeat of the sole terminal call's L2 difference.
			if (diff.kind !== 'terminal') return false;
			const sources = new Set(parityCase.ir.edges.map((edge) => edge.from));
			const sinks = parityCase.ir.nodes.filter((node) => !sources.has(node.key));
			return (
				sinks.length === 1 &&
				diffs.some(
					(call) =>
						call.node === sinks[0].key &&
						childTerminalItems(call, parityCase) &&
						JSON.stringify(call.v1) === JSON.stringify(diff.v1) &&
						JSON.stringify(call.v2) === JSON.stringify(diff.v2),
				)
			);
		},
	},
];

/** The ID of the first known divergence that matches the difference. */
export function matchKnownDivergence(
	diff: Diff,
	parityCase: ParityCase,
	diffs: Diff[] = [diff],
	registry: KnownDivergence[] = knownDivergences,
): string | undefined {
	return registry.find((entry) => entry.matches(diff, parityCase, diffs))?.id;
}
