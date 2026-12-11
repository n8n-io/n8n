/**
 * instance-ai-flavored codegen.
 *
 * Wraps `generateWorkflowCode()` to produce TypeScript that matches what the
 * instance-ai builder agent writes in its sandbox: a top `import` line, shared
 * credentials hoisted to top-level `const` declarations, and an optional JSDoc
 * header pulled from manifest metadata.
 *
 * Why dedup credentials: real-world workflows often reference the same credential
 * id from multiple nodes. The default codegen emits the same `newCredential('Name',
 * 'id')` literal at every callsite, which is structurally correct but obscures the
 * "these nodes share a credential" pattern. Hoisting makes it explicit.
 */
// Import from source module to avoid the codegen/index.ts barrel cycle.
import { generateCode } from './code-generator';
import { buildCompositeTree } from './composite-builder';
import { annotateGraph } from './graph-annotator';
import { buildSemanticGraph } from './semantic-graph';
import type { WorkflowJSON } from '../types/base';

function generateWorkflowCode(workflow: WorkflowJSON): string {
	const graph = buildSemanticGraph(workflow);
	annotateGraph(graph);
	const tree = buildCompositeTree(graph);
	return generateCode(tree, workflow, graph, {});
}

/**
 * SDK functions a workflow file may call. Order matters only for tidiness.
 *
 * A drift test (`emit-instance-ai.test.ts`) asserts this list stays in sync with the
 * function exports of `@n8n/workflow-sdk`. When you add or remove a function export,
 * the test will fail until the new name is placed either here (if a workflow file
 * may call it) or in the test's intentional-exclusion list (if it's a utility).
 */
export const SDK_FUNCTIONS = [
	'workflow',
	'n',
	'fields',
	'when',
	'cases',
	'rl',
	'cred',
	'ph',
	'ref',
	'trigger',
	'node',
	'sticky',
	'placeholder',
	'merge',
	'ifElse',
	'switchCase',
	'newCredential',
	'languageModel',
	'memory',
	'tool',
	'outputParser',
	'embedding',
	'embeddings',
	'vectorStore',
	'retriever',
	'documentLoader',
	'textSplitter',
	'reranker',
	'fromAi',
	'splitInBatches',
	'nextBatch',
	'expr',
] as const;

/** Names a workflow source file may import: `SDK_FUNCTIONS` plus helpers used inside node configs. */
export const SDK_IMPORTABLE_FUNCTIONS = [
	...SDK_FUNCTIONS,
	'nodeJson',
	'runOnceForAllItems',
	'runOnceForEachItem',
] as const;

export interface EmitInstanceAiOptions {
	/**
	 * Optional JSDoc header to prepend (already wrapped in a comment block).
	 * Typically built from the curation manifest entry.
	 */
	jsdocHeader?: string;
}

/**
 * Generate a workflow .ts file matching the shape the instance-ai builder agent writes.
 *
 * Returns a single string containing: optional JSDoc header, single import line,
 * hoisted shared credentials, and the workflow body.
 */
export function emitInstanceAi(workflow: WorkflowJSON, opts: EmitInstanceAiOptions = {}): string {
	const body = generateWorkflowCode(workflow);
	const dedupedBody = hoistSharedCredentials(body);
	const importLine = buildImports(dedupedBody);

	const sections: string[] = [];
	if (opts.jsdocHeader) sections.push(opts.jsdocHeader.trim());
	if (importLine) sections.push(importLine);
	sections.push(dedupedBody);

	return sections.join('\n\n') + '\n';
}

/**
 * Build the single SDK import line by detecting which functions appear in the body.
 * Looks for `name(` to avoid false positives from substring matches.
 */
export function buildImports(body: string): string {
	const used: string[] = [];
	for (const fn of SDK_FUNCTIONS) {
		if (containsCall(body, fn)) used.push(fn);
	}
	if (used.length === 0) return '';
	return `import { ${used.join(', ')} } from '@n8n/workflow-sdk';`;
}

function containsCall(body: string, fnName: string): boolean {
	// `\bname\(` — word-boundary anchored to avoid matching `mynewCredential(`
	const pattern = new RegExp(`\\b${fnName}\\(`);
	return pattern.test(body);
}

/**
 * Find every shared credential literal (`newCredential('Name', 'id')`, `cred('Name', 'id')`,
 * or compact `creds: { key: ['Name', 'id'] }` tuple), group by literal args, and for groups
 * with >=2 occurrences hoist a `const xCred = cred(...)` (or `newCredential(...)`) declaration
 * above the workflow body and replace each occurrence with the const.
 *
 * Single-use credentials are left inline (current codegen behavior) — hoisting them
 * adds noise without readability gain.
 */
export function hoistSharedCredentials(body: string): string {
	const callPattern = /(?:newCredential|cred)\('((?:[^'\\]|\\.)*)',\s*'((?:[^'\\]|\\.)*)'\)/g;
	const credsBlockPattern = /\bcreds:\s*\{[^{}]*\}/g;
	const tuplePattern = /\['((?:[^'\\]|\\.)*)',\s*'((?:[^'\\]|\\.)*)'\]/g;

	interface CredGroup {
		name: string;
		id: string;
		count: number;
		firstIndex: number;
		callMatches: Set<string>;
		tupleMatches: Set<string>;
		declarationRhs: string;
	}

	const groups = new Map<string, CredGroup>();
	const record = (
		name: string,
		id: string,
		index: number,
		kind: 'call' | 'tuple',
		match: string,
	) => {
		const key = `${name}::${id}`;
		let group = groups.get(key);
		if (!group) {
			group = {
				name,
				id,
				count: 0,
				firstIndex: index,
				callMatches: new Set(),
				tupleMatches: new Set(),
				declarationRhs: kind === 'call' ? match : `cred('${name}', '${id}')`,
			};
			groups.set(key, group);
		}
		group.count++;
		if (index < group.firstIndex) group.firstIndex = index;
		if (kind === 'call') {
			group.callMatches.add(match);
		} else {
			group.tupleMatches.add(match);
			group.declarationRhs = `cred('${name}', '${id}')`;
		}
	};

	let m: RegExpExecArray | null;
	while ((m = callPattern.exec(body)) !== null) {
		record(m[1], m[2], m.index, 'call', m[0]);
	}

	let blockMatch: RegExpExecArray | null;
	while ((blockMatch = credsBlockPattern.exec(body)) !== null) {
		const blockStart = blockMatch.index;
		tuplePattern.lastIndex = 0;
		let tm: RegExpExecArray | null;
		while ((tm = tuplePattern.exec(blockMatch[0])) !== null) {
			record(tm[1], tm[2], blockStart + tm.index, 'tuple', tm[0]);
		}
	}

	const usedNames = collectExistingIdentifiers(body);
	const hoists: string[] = [];
	let result = body;

	// Hoist in stable order: by first-occurrence position in the body
	const dedupable = Array.from(groups.values())
		.filter((g) => g.count >= 2)
		.sort((a, b) => a.firstIndex - b.firstIndex);

	for (const group of dedupable) {
		const constName = uniqueConstName(group.name, usedNames);
		hoists.push(`const ${constName} = ${group.declarationRhs};`);
		for (const callMatch of group.callMatches) {
			result = splitJoin(result, callMatch, constName);
		}
		if (group.tupleMatches.size > 0) {
			result = result.replace(credsBlockPattern, (block) => {
				let updated = block;
				for (const tupleMatch of group.tupleMatches) {
					updated = splitJoin(updated, tupleMatch, constName);
				}
				return updated;
			});
		}
	}

	if (hoists.length === 0) return body;
	return `${hoists.join('\n')}\n\n${result}`;
}

function splitJoin(haystack: string, needle: string, replacement: string): string {
	return haystack.split(needle).join(replacement);
}

/**
 * Build a deterministic, readable `const` name from a credential display name.
 * `'OpenAI account'` → `openAiAccountCred`. Suffixes a number on collision.
 */
export function uniqueConstName(credName: string, used: Set<string>): string {
	const sanitised = credName
		.replace(/[^a-zA-Z0-9]+/g, ' ')
		.trim()
		.split(/\s+/)
		.filter(Boolean);

	let camel: string;
	if (sanitised.length === 0) {
		camel = 'shared';
	} else {
		camel =
			sanitised[0].charAt(0).toLowerCase() +
			sanitised[0].slice(1) +
			sanitised
				.slice(1)
				.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
				.join('');
	}

	const base = `${camel}Cred`;
	let candidate = base;
	let i = 1;
	while (used.has(candidate)) {
		i++;
		candidate = `${base}${i}`;
	}
	used.add(candidate);
	return candidate;
}

/**
 * Collect identifier-shaped tokens already present in the body so newly hoisted
 * `const` names don't shadow existing locals.
 */
function collectExistingIdentifiers(body: string): Set<string> {
	const ids = new Set<string>();
	const pattern = /\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g;
	let m: RegExpExecArray | null;
	while ((m = pattern.exec(body)) !== null) ids.add(m[1]);
	return ids;
}
