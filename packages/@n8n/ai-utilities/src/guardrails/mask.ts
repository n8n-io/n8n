import type { GuardrailResult } from './types';

/** Escapes regex metacharacters so a match replaces literally. Same form as the keywords check. */
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replaces every occurrence of the given strings with their tokens, without a pass over the text
 * per string.
 *
 * Longer matches take precedence over shorter ones (then the order the strings were given in,
 * then the leftmost occurrence), and a replaced range is never replaced again.
 *
 * An Aho-Corasick automaton over the reversed strings, run over the reversed text, finds the
 * longest string starting at every position in one pass, so at most one candidate per position is
 * kept however much the strings overlap. A candidate that is blocked by a higher priority match
 * falls back to the next shorter string that starts at the same position.
 */
function replaceEntities(text: string, entities: Record<string, string>): string {
	const patterns = Object.keys(entities).filter((pattern) => pattern.length > 0);
	if (patterns.length === 0) return text;

	// Edges are keyed by node * 65536 + code unit
	const edges = new Map<number, number>();
	const parent: number[] = [0];
	const parentCode: number[] = [0];
	const depth: number[] = [0];
	// Set on the node that ends a (reversed) string
	const patternLength: number[] = [0];
	const patternToken: string[] = [''];
	const patternRank: number[] = [0];
	let rank = 0;

	for (const pattern of patterns) {
		let node = 0;
		for (let i = pattern.length - 1; i >= 0; i--) {
			const code = pattern.charCodeAt(i);
			const key = node * 65536 + code;
			let next = edges.get(key);
			if (next === undefined) {
				next = parent.length;
				edges.set(key, next);
				parent.push(node);
				parentCode.push(code);
				depth.push(depth[node] + 1);
				patternLength.push(0);
				patternToken.push('');
				patternRank.push(0);
			}
			node = next;
		}
		patternLength[node] = pattern.length;
		patternToken[node] = entities[pattern];
		patternRank[node] = rank++;
	}

	const nodeCount = parent.length;
	const fail = new Array<number>(nodeCount).fill(0);
	// The nearest proper suffix of a node that ends a string, or 0. In the reversed automaton
	// these are the shorter strings that start at the same position of the text.
	const dictLink = new Array<number>(nodeCount).fill(0);

	// Visit nodes by increasing depth, so a node's parent already has its fail link
	const byDepth: number[] = [];
	for (let node = 1; node < nodeCount; node++) byDepth.push(node);
	byDepth.sort((a, b) => depth[a] - depth[b]);

	for (const node of byDepth) {
		if (depth[node] === 1) continue;
		let state = fail[parent[node]];
		let target = edges.get(state * 65536 + parentCode[node]);
		while (target === undefined && state !== 0) {
			state = fail[state];
			target = edges.get(state * 65536 + parentCode[node]);
		}
		fail[node] = target ?? 0;
		dictLink[node] = patternLength[fail[node]] > 0 ? fail[node] : dictLink[fail[node]];
	}

	// One candidate per start position: the longest string that starts there
	const candidateStart: number[] = [];
	const candidateNode: number[] = [];
	const byLength = new Map<number, number[]>();
	const addCandidate = (start: number, node: number) => {
		const index = candidateStart.length;
		candidateStart.push(start);
		candidateNode.push(node);
		const length = patternLength[node];
		const bucket = byLength.get(length);
		if (bucket) bucket.push(index);
		else byLength.set(length, [index]);
	};

	let state = 0;
	for (let i = text.length - 1; i >= 0; i--) {
		const code = text.charCodeAt(i);
		let target = edges.get(state * 65536 + code);
		while (target === undefined && state !== 0) {
			state = fail[state];
			target = edges.get(state * 65536 + code);
		}
		state = target ?? 0;
		const hit = patternLength[state] > 0 ? state : dictLink[state];
		if (hit !== 0) addCandidate(i, hit);
	}
	if (candidateStart.length === 0) return text;

	// Longest first, then in the order the strings were given, then leftmost. A candidate that
	// overlaps a range already replaced is dropped when its own start is taken, and otherwise
	// retried with the next shorter string that starts at the same position.
	const lengths = new Set<number>();
	for (const pattern of patterns) lengths.add(pattern.length);
	const replaced = new Uint8Array(text.length);
	const chosenStart: number[] = [];
	const chosenNode: number[] = [];

	for (const length of [...lengths].sort((a, b) => b - a)) {
		const bucket = byLength.get(length);
		if (!bucket) continue;
		bucket.sort(
			(a, b) =>
				patternRank[candidateNode[a]] - patternRank[candidateNode[b]] ||
				candidateStart[a] - candidateStart[b],
		);

		for (const index of bucket) {
			const start = candidateStart[index];
			if (replaced[start] === 1) continue;
			const end = start + length;
			// Candidates are resolved longest first, so a range replaced earlier is at
			// least as long as this candidate. If it overlaps this candidate without
			// covering its start, it must cover its end too: checking both endpoints
			// gives the same result as scanning every position in between, without the
			// quadratic cost for long candidates.
			const free = replaced[end - 1] === 0;
			if (free) {
				replaced.fill(1, start, end);
				chosenStart.push(start);
				chosenNode.push(candidateNode[index]);
				continue;
			}
			const shorter = dictLink[candidateNode[index]];
			if (shorter !== 0) addCandidate(start, shorter);
		}
	}

	const order = chosenStart
		.map((_, index) => index)
		.sort((a, b) => chosenStart[a] - chosenStart[b]);
	let result = '';
	let position = 0;
	for (const index of order) {
		const node = chosenNode[index];
		result += text.slice(position, chosenStart[index]) + patternToken[node];
		position = chosenStart[index] + patternLength[node];
	}
	return result + text.slice(position);
}

/**
 * Replaces the matches the guardrail checks reported with typed mask tokens:
 * `maskEntities` become `<TYPE>` and `matchedKeywords` become `<KEYWORD>`.
 * Longer matches replace first, so a shorter match cannot leave a partial of a
 * longer one behind. Replacement treats every character literally, so a match
 * cannot inject regex syntax.
 */
export function redactMatches(text: string, results: GuardrailResult[]): string {
	// A null prototype keeps a literal `__proto__` keyword from hitting the
	// inherited setter instead of creating an entry.
	const entities: Record<string, string> = Object.create(null);
	const keywords: Record<string, string> = Object.create(null);
	for (const result of results) {
		for (const [entityType, values] of Object.entries(result.info?.maskEntities ?? {})) {
			for (const value of values) {
				entities[value] = `<${entityType}>`;
			}
		}
		const matched = result.info?.matchedKeywords;
		if (Array.isArray(matched)) {
			for (const keyword of matched) {
				if (typeof keyword === 'string') keywords[keyword] = '<KEYWORD>';
			}
		}
	}
	if (Object.keys(entities).length === 0 && Object.keys(keywords).length === 0) return text;

	let masked = replaceEntities(text, entities);
	// The keyword check matches case-insensitively and reports only the
	// first-seen casing, so replacement must ignore case too or the other
	// spellings of a flagged word survive. Without word boundaries this can
	// over-mask a word that contains the keyword, which is the safe direction.
	const keywordEntries = Object.entries(keywords).sort((a, b) => b[0].length - a[0].length);
	for (const [keyword, token] of keywordEntries) {
		masked = masked.replace(new RegExp(escapeRegExp(keyword), 'giu'), token);
	}
	return masked;
}
