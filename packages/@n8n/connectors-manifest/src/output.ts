import { isRecord } from '@n8n/utils/is-record';

import type { Action } from './schema';

function getPath(value: unknown, path: string): unknown {
	let current = value;
	for (const key of path.split('.')) {
		if (!isRecord(current)) return undefined;
		current = current[key];
	}
	return current;
}

function pickPaths(value: unknown, paths: string[][]): unknown {
	if (Array.isArray(value)) return value.map((item) => pickPaths(item, paths));
	if (!isRecord(value)) return value;

	const byKey = new Map<string, string[][]>();
	for (const [key, ...rest] of paths) {
		const list = byKey.get(key) ?? [];
		list.push(rest);
		byKey.set(key, list);
	}

	const result: Record<string, unknown> = {};
	for (const [key, rests] of byKey) {
		if (!(key in value)) continue;
		const inner = value[key];
		// An empty rest means "keep the whole value" and wins over narrower paths.
		result[key] = rests.some((rest) => rest.length === 0) ? inner : pickPaths(inner, rests);
	}
	return result;
}

/**
 * Keeps only the listed dot paths. For arrays, the remaining path applies to
 * every item, so `labels.name` keeps the `name` of each label.
 */
export function pick(value: unknown, paths: string[]): unknown {
	return pickPaths(
		value,
		paths.map((p) => p.split('.')),
	);
}

/** Applies the action's `output` rules to a response body. */
export function shapeOutput(action: Pick<Action, 'output'>, body: unknown): unknown {
	let result = body;
	if (action.output?.root) result = getPath(result, action.output.root);
	if (action.output?.pick) result = pick(result, action.output.pick);
	return result;
}
