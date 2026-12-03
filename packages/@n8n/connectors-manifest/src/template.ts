/**
 * Minimal template syntax for manifests: `{{input.path}}` and `{{auth.path}}`.
 * There are no expressions, functions or loops, so templates convert to n8n
 * expressions mechanically.
 */

import { isRecord } from '@n8n/utils/is-record';

export type TemplateRoot = 'input' | 'auth';

export type TemplateToken =
	| { kind: 'text'; value: string }
	| { kind: 'ref'; root: TemplateRoot; path: string[] };

export interface TemplateContext {
	input: Record<string, unknown>;
	auth: Record<string, unknown>;
}

const REF_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;
const SINGLE_REF_PATTERN = /^\{\{\s*([^{}]+?)\s*\}\}$/;

export class TemplateError extends Error {}

function parseRef(expression: string): { root: TemplateRoot; path: string[] } {
	const [root, ...path] = expression.split('.');
	if ((root !== 'input' && root !== 'auth') || path.length === 0 || path.some((p) => !p)) {
		throw new TemplateError(
			`Invalid template reference "{{${expression}}}". Use {{input.<name>}} or {{auth.<name>}}`,
		);
	}
	return { root, path };
}

export function parseTemplate(template: string): TemplateToken[] {
	const tokens: TemplateToken[] = [];
	let lastIndex = 0;
	for (const match of template.matchAll(REF_PATTERN)) {
		const index = match.index ?? 0;
		if (index > lastIndex) tokens.push({ kind: 'text', value: template.slice(lastIndex, index) });
		tokens.push({ kind: 'ref', ...parseRef(match[1]) });
		lastIndex = index + match[0].length;
	}
	if (lastIndex < template.length) tokens.push({ kind: 'text', value: template.slice(lastIndex) });
	return tokens;
}

/** Returns the reference when the template is exactly one `{{...}}`, else `undefined`. */
export function parseSingleRef(
	template: string,
): { root: TemplateRoot; path: string[] } | undefined {
	const match = SINGLE_REF_PATTERN.exec(template);
	return match ? parseRef(match[1]) : undefined;
}

/** Lists every reference used in a value, deeply. */
export function collectRefs(value: unknown): Array<{ root: TemplateRoot; path: string[] }> {
	if (typeof value === 'string') {
		return parseTemplate(value).flatMap((t) => (t.kind === 'ref' ? [t] : []));
	}
	if (Array.isArray(value)) return value.flatMap(collectRefs);
	if (value !== null && typeof value === 'object') return Object.values(value).flatMap(collectRefs);
	return [];
}

function resolve(ctx: TemplateContext, root: TemplateRoot, path: string[]): unknown {
	let current: unknown = ctx[root];
	for (const key of path) {
		if (!isRecord(current)) return undefined;
		current = current[key];
	}
	return current;
}

function stringify(value: unknown): string {
	if (value === undefined || value === null) return '';
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean') return value.toString();
	return JSON.stringify(value) ?? '';
}

/**
 * Renders a string template. A template that is exactly one reference keeps the
 * type of the referenced value, so `"{{input.count}}"` stays a number.
 */
export function renderString(
	template: string,
	ctx: TemplateContext,
	encode: (value: string) => string = (v) => v,
): unknown {
	const single = parseSingleRef(template);
	if (single) {
		const value = resolve(ctx, single.root, single.path);
		return typeof value === 'string' ? encode(value) : value;
	}
	return parseTemplate(template)
		.map((t) => (t.kind === 'text' ? t.value : encode(stringify(resolve(ctx, t.root, t.path)))))
		.join('');
}

export function isEmptyValue(value: unknown): boolean {
	return value === undefined || value === null || value === '';
}

/**
 * Renders every string in a value, deeply. Object keys whose value renders to
 * an empty value are dropped, so optional inputs do not send empty parameters.
 */
export function renderValue(value: unknown, ctx: TemplateContext): unknown {
	if (typeof value === 'string') return renderString(value, ctx);
	if (Array.isArray(value)) return value.map((v) => renderValue(v, ctx));
	if (value !== null && typeof value === 'object') {
		const result: Record<string, unknown> = {};
		for (const [key, inner] of Object.entries(value)) {
			const rendered = renderValue(inner, ctx);
			if (!isEmptyValue(rendered)) result[key] = rendered;
		}
		return result;
	}
	return value;
}

/** Renders a URL path. Values are URL-encoded so they cannot add path segments. */
export function renderPath(template: string, ctx: TemplateContext): string {
	return parseTemplate(template)
		.map((t) =>
			t.kind === 'text' ? t.value : encodeURIComponent(stringify(resolve(ctx, t.root, t.path))),
		)
		.join('');
}
