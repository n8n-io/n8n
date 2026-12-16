import { isRecord } from '@n8n/utils/is-record';
import { checkEngineV2Eligibility } from '@n8n/workflow-engine-check';
import { getChildNodes, getParentNodes, mapConnectionsByDestination } from 'n8n-workflow';

import type { IrNode, ParityCase } from '../grammar/ir';
import type { RawOutcome } from '../runners/runner';
import type { Diff } from './compare';
import type { Outcome } from './normalize';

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
			for (const next of changes) {
				if (next.node === edge.to && extraItemsOn(next) === extraItemsOn(source)) {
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

/** A Set node can write a different value when v2 combines several v1 batches. */
export function batchFields({ ir, workflow }: ParityCase, node: string, v1: Outcome, v2: Outcome) {
	const fields = new Set<string>();
	const batchRead = /\$(input\.|runIndex|itemIndex)/;
	const parents = getParentNodes(mapConnectionsByDestination(workflow.connections), node);
	for (const key of [...parents, node]) {
		if (!(v1.nodes[key]?.length > 1 && v2.nodes[key]?.length === 1)) continue;
		const entry = ir.nodes.find((candidate) => candidate.key === key);
		if (entry?.catalogId === 'set.raw' && typeof entry.params.jsonOutput === 'string') {
			// The generator writes each expression as a separate JSON template field.
			for (const [, name, value] of entry.params.jsonOutput.matchAll(
				/"([^"]+)": \{\{ ([^{}]+) \}\}/g,
			)) {
				if (batchRead.test(value)) fields.add(name);
			}
		}
		if (entry?.catalogId !== 'set.manual') continue;
		const { assignments } = entry.params;
		if (!isRecord(assignments) || !Array.isArray(assignments.assignments)) continue;
		for (const field of assignments.assignments) {
			if (!isRecord(field) || typeof field.name !== 'string') continue;
			if (typeof field.value === 'string' && batchRead.test(field.value)) {
				fields.add(field.name);
			}
		}
	}
	return fields;
}

export const knownDivergences: KnownDivergence[] = [
	{
		id: 'INPUT_SLOT_CONVERGENCE',
		linear: 'CET-1261',
		description: 'Engine v2 combines connections to one input. Engine v1 runs each separately.',
		matches(diff, { workflow }, diffs) {
			if (!['runCount', 'items', 'terminal'].includes(diff.kind)) return false;
			const combined = (key: string) =>
				diffs.find(
					(entry) =>
						entry.kind === 'runCount' &&
						entry.node === key &&
						typeof entry.v1 === 'number' &&
						entry.v1 > 1 &&
						entry.v2 === 1,
				);
			const reasons = checkEngineV2Eligibility(workflow).reasons;
			const explained = ({ node, kind }: Diff) =>
				node !== undefined &&
				(kind === 'runCount' || kind === 'items') &&
				combined(node)?.sameBatchContents &&
				reasons.some(
					({ code, nodeName }) =>
						code === 'INPUT_SLOT_CONVERGENCE' &&
						nodeName !== undefined &&
						combined(nodeName) &&
						(nodeName === node || getChildNodes(workflow.connections, nodeName).includes(node)),
				);
			if (diff.kind !== 'terminal') return Boolean(explained(diff));
			// L1 repeats the combined terminal items. Keep it if any node has an unexplained difference.
			const changes = diffs.filter((entry) => entry.level === 'L2');
			return changes.length > 0 && changes.every(explained);
		},
	},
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
