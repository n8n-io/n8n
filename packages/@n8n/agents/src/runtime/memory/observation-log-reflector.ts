import { extractJsonCandidate } from '@n8n/ai-utilities/llm-output';
import { isRecord } from '@n8n/utils/is-record';

import { uniqueStrings } from './memory-lifecycle';
import { reportSideCallUsage } from './forward-usage';
import { outputTokenCounter } from './measured-tokens';
import { redactText } from '../../sdk/guardrails';
import type { AgentExecutionCounter, TokenUsage } from '../../types/sdk/agent';
import type {
	BuiltObservationLogStore,
	ObservationLogEntry,
	ObservationLogReflectFn,
	ObservationLogReflectorInput,
	ObservationLogMarker,
	ObservationLogMerge,
	ObservationLogReflection,
	ObservationLogReflectionResult,
} from '../../types/sdk/observation-log';
import { getStoredObservationTokenCount } from '../../types/sdk/observation-log';
import type { BuiltTelemetry } from '../../types/telemetry';
import { estimateObservationTokens, type TokenCounter } from '../model/model-token-counter';

export type { ObservationLogReflectFn, ObservationLogReflectorInput };

const MARKER_LABELS: Record<ObservationLogMarker, string> = {
	critical: 'CRITICAL',
	important: 'IMPORTANT',
	info: 'INFO',
	completion: 'COMPLETION',
};

const REFLECTOR_OVER_BUDGET_WARNING =
	'Observation log remains over reflector budget after reflection';

/** Share of the target that the newest observations take. They stay as written. */
const KEEP_SHARE = 1 / 3;

/**
 * The least and the most of its length that the older part keeps in one pass.
 * A harder squeeze loses detail. A log that is still too long is reflected
 * again after the next observation.
 */
const REFLECT_SHARES = [0.2, 0.7] as const;

export type ObservationLogReflectorMemory = BuiltObservationLogStore;

export interface ObservationLogReflectorWarning {
	message: string;
	observationScopeId: string;
	tokenCount: number;
	tokenBudget: number;
}

export interface RunObservationLogReflectorOpts {
	memory: ObservationLogReflectorMemory;
	observationScopeId: string;
	reflectorThresholdTokens: number;
	/**
	 * Log size the Reflector aims for, below `reflectorThresholdTokens`, so the
	 * log is not reflected again at every observation. The newest observations
	 * stay as written, and only the older ones are reflected. Without it, the
	 * whole log is reflected toward the threshold.
	 */
	reflectorTargetTokens?: number;
	reflect: ObservationLogReflectFn;
	tokenCounter?: TokenCounter;
	now?: Date;
	onWarning?: (warning: ObservationLogReflectorWarning) => void;
	executionCounter?: AgentExecutionCounter;
	telemetry?: BuiltTelemetry;
	modelFetch?: typeof globalThis.fetch;
	functionId?: string;
	/**
	 * Receives the reflector model call's usage the moment it resolves, before
	 * any parsing or persistence. Forwarding it here (rather than only on the
	 * success return) keeps a billed reflector call priced even when later
	 * post-processing throws. Fire-and-forget from the caller's perspective.
	 */
	onUsage?: (model: string | undefined, usage: TokenUsage | undefined) => void | Promise<void>;
}

export type RunObservationLogReflectorResult =
	| { status: 'skipped'; reason: 'below-threshold'; tokenCount: number }
	| {
			status: 'ran';
			tokenCount: number;
			remainingTokenCount: number;
			overBudgetAfterReflection: boolean;
			reflection: ObservationLogReflection;
			result: ObservationLogReflectionResult;
			/** Normalized token usage from the reflector LLM call, when the provider reports it. */
			usage?: TokenUsage;
			/** Stable model id string of the model that produced the reflection. */
			model?: string;
	  };

export function parseObservationLogReflectionJson(output: string): ObservationLogReflection {
	let parsed: unknown;
	try {
		parsed = JSON.parse(extractJsonCandidate(output));
	} catch {
		throw new Error('Reflector output must be valid JSON');
	}
	if (!isRecord(parsed)) throw new Error('Reflector output must be a JSON object');

	return {
		drop: readStringArray(parsed.drop ?? [], 'drop'),
		merge: readMergeArray(parsed.merge ?? []),
	};
}

export function renderObservationLogForReflection(entries: ObservationLogEntry[]): string {
	const activeEntries = entries.filter((entry) => entry.status === 'active').sort(compareEntries);
	const activeIds = new Set(activeEntries.map((entry) => entry.id));
	const childrenByParent = new Map<string, ObservationLogEntry[]>();
	const roots: ObservationLogEntry[] = [];

	for (const entry of activeEntries) {
		if (entry.parentId && activeIds.has(entry.parentId)) {
			const children = childrenByParent.get(entry.parentId) ?? [];
			children.push(entry);
			childrenByParent.set(entry.parentId, children);
		} else {
			roots.push(entry);
		}
	}

	const lines: string[] = [];
	const visited = new Set<string>();
	const renderTree = (entry: ObservationLogEntry, indent = '') => {
		if (visited.has(entry.id)) return;
		visited.add(entry.id);
		lines.push(renderReflectionBullet(entry, indent));
		for (const child of childrenByParent.get(entry.id) ?? []) {
			renderTree(child, `${indent}  `);
		}
	};
	for (const root of roots) {
		renderTree(root);
	}
	for (const entry of activeEntries) {
		if (!visited.has(entry.id)) renderTree(entry);
	}

	return lines.join('\n');
}

export function normalizeObservationLogReflection(
	activeObservationLog: ObservationLogEntry[],
	reflection: ObservationLogReflection,
): ObservationLogReflection {
	const activeEntries = activeObservationLog.filter((entry) => entry.status === 'active');
	const activeById = new Map(activeEntries.map((entry) => [entry.id, entry]));
	const childrenByParent = new Map<string, ObservationLogEntry[]>();
	for (const entry of activeEntries) {
		if (!entry.parentId) continue;
		const children = childrenByParent.get(entry.parentId) ?? [];
		children.push(entry);
		childrenByParent.set(entry.parentId, children);
	}

	const claimedMergeIds = new Set<string>();
	const merge = reflection.merge
		.map((entry) => {
			const supersedes = uniqueStrings(
				entry.supersedes
					.filter((id) => activeById.has(id))
					.flatMap((id) => [id, ...descendantIds(id, childrenByParent)]),
			).filter((id) => !claimedMergeIds.has(id));

			for (const id of supersedes) claimedMergeIds.add(id);
			if (supersedes.length === 0) return null;

			return {
				...entry,
				supersedes,
			};
		})
		.filter((entry): entry is ObservationLogMerge => entry !== null);

	const droppedIds = new Set<string>();
	for (const id of reflection.drop) {
		if (!activeById.has(id) || claimedMergeIds.has(id)) continue;

		for (const candidateId of [id, ...descendantIds(id, childrenByParent)]) {
			if (!claimedMergeIds.has(candidateId)) droppedIds.add(candidateId);
		}
	}

	const removedIds = new Set([...droppedIds, ...claimedMergeIds]);
	return {
		drop: [...droppedIds],
		merge: merge.map((entry) => ({
			...entry,
			parentId: normalizeReplacementParentId(
				entry.parentId,
				entry.supersedes,
				activeById,
				removedIds,
			),
		})),
	};
}

export async function runObservationLogReflector(
	opts: RunObservationLogReflectorOpts,
): Promise<RunObservationLogReflectorResult> {
	const { memory, observationScopeId, reflectorThresholdTokens } = opts;
	const tokenCounter = opts.tokenCounter ?? estimateObservationTokens;
	const activeObservationLog = await memory.getActiveObservationLog({
		observationScopeId,
		order: 'asc',
	});
	const tokenCount = countObservationTokens(activeObservationLog);
	if (tokenCount <= reflectorThresholdTokens) {
		return { status: 'skipped', reason: 'below-threshold', tokenCount };
	}

	const now = opts.now ?? new Date();
	const target = opts.reflectorTargetTokens;
	const { older, keptTokens } =
		target === undefined
			? { older: activeObservationLog, keptTokens: 0 }
			: splitNewest(activeObservationLog, target * KEEP_SHARE);
	const olderTokens = tokenCount - keptTokens;
	const olderOnly = older.length < activeObservationLog.length;
	const renderedObservationLog = renderObservationLogForReflection(older);
	const reflectResult = await opts.reflect({
		observationScopeId,
		now,
		activeObservationLog: older,
		renderedObservationLog,
		tokenCount: olderTokens,
		tokenBudget:
			target === undefined
				? reflectorThresholdTokens
				: Math.max(1, Math.round(olderTokens * squeezeShare(target - keptTokens, olderTokens))),
		...(olderOnly && { olderOnly }),
		executionCounter: opts.executionCounter,
		telemetry: opts.telemetry,
		modelFetch: opts.modelFetch,
		functionId: opts.functionId,
	});
	const output = typeof reflectResult === 'string' ? reflectResult : reflectResult.text;
	const reflectUsage = typeof reflectResult === 'string' ? undefined : reflectResult.usage;
	const reflectModel = typeof reflectResult === 'string' ? undefined : reflectResult.model;
	// Forward usage immediately after the model call, before parsing or
	// persistence, so a billed reflector turn is priced even when the
	// post-processing below throws. Fire-and-forget: never block on pricing,
	// and never let a callback throw or rejection abort reflection.
	reportSideCallUsage(opts.onUsage, reflectModel, reflectUsage);
	const normalized = normalizeObservationLogReflection(
		older,
		withCreatedAt(parseObservationLogReflectionJson(output), now, olderOnly ? older : undefined),
	);
	const mergeTokenCounter = outputTokenCounter(output, reflectUsage, tokenCounter);
	const reflection: ObservationLogReflection = {
		...normalized,
		merge: await Promise.all(
			normalized.merge.map(async (merge) => {
				const text = redactText(merge.text).text;
				return { ...merge, text, tokenCount: await mergeTokenCounter(text) };
			}),
		),
	};
	const result = await memory.applyObservationLogReflection({ observationScopeId }, reflection);

	const remainingTokenCount = countObservationTokens(
		await memory.getActiveObservationLog({ observationScopeId }),
	);
	const overBudgetAfterReflection = remainingTokenCount > reflectorThresholdTokens;
	if (overBudgetAfterReflection) {
		opts.onWarning?.({
			message: REFLECTOR_OVER_BUDGET_WARNING,
			observationScopeId,
			tokenCount: remainingTokenCount,
			tokenBudget: reflectorThresholdTokens,
		});
	}

	return {
		status: 'ran',
		tokenCount,
		remainingTokenCount,
		overBudgetAfterReflection,
		reflection,
		result,
		usage: reflectUsage,
		model: reflectModel,
	};
}

/**
 * Split the log into the older entries to reflect and the newest ones to keep
 * as written. Keeps whole groups (a root and its children), newest first, up
 * to `keepTokens`. Always leaves at least one group to reflect.
 */
function splitNewest(
	entries: ObservationLogEntry[],
	keepTokens: number,
): { older: ObservationLogEntry[]; keptTokens: number } {
	const active = entries.filter((entry) => entry.status === 'active').sort(compareEntries);
	const byId = new Map(active.map((entry) => [entry.id, entry]));
	const rootOf = (entry: ObservationLogEntry): string => {
		let current = entry;
		const seen = new Set<string>();
		while (current.parentId && !seen.has(current.id)) {
			seen.add(current.id);
			const parent = byId.get(current.parentId);
			if (!parent) break;
			current = parent;
		}
		return current.id;
	};
	const groups = new Map<string, ObservationLogEntry[]>();
	for (const entry of active) {
		const root = rootOf(entry);
		groups.set(root, [...(groups.get(root) ?? []), entry]);
	}
	const ordered = [...groups.values()];
	let head = ordered.length;
	let keptTokens = 0;
	while (head > 1) {
		const size = countObservationTokens(ordered[head - 1]);
		if (keptTokens + size > keepTokens) break;
		keptTokens += size;
		head--;
	}
	return { older: ordered.slice(0, head).flat(), keptTokens };
}

/** The share of its length the older part keeps, so the whole log lands near the target. */
function squeezeShare(roomTokens: number, olderTokens: number): number {
	const [least, most] = REFLECT_SHARES;
	if (olderTokens <= 0) return most;
	return Math.min(most, Math.max(least, roomTokens / olderTokens));
}

function descendantIds(id: string, childrenByParent: Map<string, ObservationLogEntry[]>): string[] {
	const descendants: string[] = [];
	const visit = (parentId: string) => {
		for (const child of childrenByParent.get(parentId) ?? []) {
			descendants.push(child.id);
			visit(child.id);
		}
	};
	visit(id);
	return descendants;
}

function normalizeReplacementParentId(
	parentId: string | null | undefined,
	supersedes: string[],
	activeById: Map<string, ObservationLogEntry>,
	removedIds: Set<string>,
): string | null | undefined {
	if (parentId === null) return null;
	if (parentId !== undefined) {
		return activeById.has(parentId) && !removedIds.has(parentId) ? parentId : null;
	}
	return inferSharedSurvivingParentId(supersedes, activeById, removedIds);
}

/**
 * When a child-only merge omits `parentId`, keep it attached if every top-level
 * entry in `supersedes` shares the same surviving parent.
 */
function inferSharedSurvivingParentId(
	supersedes: string[],
	activeById: Map<string, ObservationLogEntry>,
	removedIds: Set<string>,
): string | undefined {
	const supersededSet = new Set(supersedes);
	let sharedParentId: string | undefined;
	for (const id of supersedes) {
		const entry = activeById.get(id);
		if (!entry) continue;
		// Skip descendants expanded from another superseded entry in the same merge.
		if (entry.parentId && supersededSet.has(entry.parentId)) continue;
		if (!entry.parentId || !activeById.has(entry.parentId) || removedIds.has(entry.parentId)) {
			return undefined;
		}
		if (sharedParentId === undefined) {
			sharedParentId = entry.parentId;
		} else if (sharedParentId !== entry.parentId) {
			return undefined;
		}
	}
	return sharedParentId;
}

function readStringArray(value: unknown, fieldName: string): string[] {
	if (!Array.isArray(value)) throw new Error(`Reflector field "${fieldName}" must be an array`);
	const strings: string[] = [];
	for (const item of value) {
		if (typeof item !== 'string') {
			throw new Error(`Reflector field "${fieldName}" must contain only strings`);
		}
		strings.push(item);
	}
	return strings;
}

function readMergeArray(value: unknown): ObservationLogMerge[] {
	if (!Array.isArray(value)) throw new Error('Reflector field "merge" must be an array');
	return value.map(readMerge);
}

function readMerge(value: unknown, index: number): ObservationLogMerge {
	if (!isRecord(value)) throw new Error(`Reflector merge[${index}] must be an object`);
	const supersedes = readStringArray(value.supersedes, `merge[${index}].supersedes`);
	const marker = readMarker(value.marker, index);
	if (typeof value.text !== 'string') {
		throw new Error(`Reflector merge[${index}].text must be a string`);
	}

	const parentId = readOptionalParentId(value.parentId, index);
	return {
		supersedes,
		marker,
		text: value.text,
		...(parentId !== undefined && { parentId }),
	};
}

function readMarker(value: unknown, index: number): ObservationLogMarker {
	if (typeof value !== 'string') {
		throw new Error(`Reflector merge[${index}].marker must be a known observation marker`);
	}

	switch (value.toUpperCase()) {
		case 'CRITICAL':
			return 'critical';
		case 'IMPORTANT':
			return 'important';
		case 'INFO':
			return 'info';
		case 'COMPLETION':
			return 'completion';
		default:
			throw new Error(`Reflector merge[${index}].marker must be a known observation marker`);
	}
}

function readOptionalParentId(value: unknown, index: number): string | null | undefined {
	if (value === undefined) return undefined;
	if (value === null || typeof value === 'string') return value;
	throw new Error(`Reflector merge[${index}].parentId must be a string or null`);
}

/**
 * Date each replacement. When newer entries stay as written, a replacement
 * takes the date of the newest entry it replaces, so it stays before them.
 */
function withCreatedAt(
	reflection: ObservationLogReflection,
	now: Date,
	reflected?: ObservationLogEntry[],
): ObservationLogReflection {
	const createdAtById = new Map(reflected?.map((entry) => [entry.id, entry.createdAt.getTime()]));
	return {
		drop: reflection.drop,
		merge: reflection.merge.map((merge, index) => {
			if (merge.createdAt) return merge;
			const replaced = merge.supersedes
				.map((id) => createdAtById.get(id))
				.filter((time): time is number => time !== undefined);
			const createdAt =
				reflected && replaced.length > 0
					? new Date(Math.max(...replaced))
					: new Date(now.getTime() + index);
			return { ...merge, createdAt };
		}),
	};
}

function countObservationTokens(entries: ObservationLogEntry[]): number {
	return entries.reduce((total, entry) => total + getStoredObservationTokenCount(entry), 0);
}

function compareEntries(a: ObservationLogEntry, b: ObservationLogEntry): number {
	const timeDiff = a.createdAt.getTime() - b.createdAt.getTime();
	if (timeDiff !== 0) return timeDiff;
	return a.id.localeCompare(b.id);
}

function renderReflectionBullet(entry: ObservationLogEntry, indent = ''): string {
	return `${indent}* [${entry.id}] ${MARKER_LABELS[entry.marker]} ${entry.createdAt.toISOString()} ${entry.text}`;
}
