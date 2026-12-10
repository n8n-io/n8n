import { autoFixSpec, createSpecStreamCompiler, type Spec } from '@json-render/core';
import { isRecord } from '@n8n/utils/is-record';

export type CompiledGenUiStatus = 'streaming' | 'ready' | 'invalid';

export interface CompiledGenUiResult {
	status: CompiledGenUiStatus;
	spec: Spec | null;
}

function isRenderableSpec(candidate: unknown): candidate is Spec {
	if (!isRecord(candidate)) return false;
	if (typeof candidate.root !== 'string' || !candidate.root) return false;
	if (!isRecord(candidate.elements)) return false;

	return Object.prototype.hasOwnProperty.call(candidate.elements, candidate.root);
}

/**
 * Fallback parser for models that emit a single raw JSON spec object instead of
 * RFC 6902 JSONL patches.
 */
function tryParseRawSpecObject(source: string): Spec | null {
	const trimmed = source.trim();
	if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;

	try {
		const parsed: unknown = JSON.parse(trimmed);
		return isRenderableSpec(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

/**
 * Compiles a ` ```spec ` code block into a renderable json-render `Spec`.
 *
 * While `streaming` is true, incomplete trailing lines stay buffered and a
 * not-yet-renderable spec returns `status: 'streaming'` so callers can render a
 * loading state instead of raw JSONL.
 */
export function compileGenUiSpec(source: string, streaming: boolean): CompiledGenUiResult {
	const trimmed = source.trim();
	if (!trimmed) {
		return { status: streaming ? 'streaming' : 'invalid', spec: null };
	}

	const compiler = createSpecStreamCompiler<Spec>();
	compiler.push(streaming ? source : `${source}\n`);
	const streamed = compiler.getResult();

	let candidate: Spec | null = isRenderableSpec(streamed) ? streamed : null;

	if (!candidate && !streaming) {
		candidate = tryParseRawSpecObject(trimmed);
	}

	if (!candidate) {
		return { status: streaming ? 'streaming' : 'invalid', spec: null };
	}

	const { spec: fixed } = autoFixSpec(candidate, { lossy: !streaming });

	return {
		status: 'ready',
		spec: isRenderableSpec(fixed) ? fixed : candidate,
	};
}
