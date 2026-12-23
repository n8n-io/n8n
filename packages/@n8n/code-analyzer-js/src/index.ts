import { BuiltInsParser } from './built-ins-parser';
import { BuiltInsParserState } from './built-ins-parser-state';

const parser = new BuiltInsParser();

export interface CodeAnalysis {
	readonly neededNodeNames: ReadonlySet<string>;
	readonly needsAllNodes: boolean;
	readonly needs$env: boolean;
	readonly needs$input: boolean;
	readonly needs$execution: boolean;
	readonly needs$prevNode: boolean;
	/**
	 * Keep all task data when a fallback reason is set:
	 * - `parse_error`: The parser could not read the code.
	 * - `all_nodes`: The parser cannot narrow down the set of nodes, for example
	 *   when the code uses a dynamic node name or follows item links.
	 * - `indirect`: The code can read data that the flags do not cover, for example
	 *   through an alias for `$` or a call to `$evaluateExpression`.
	 */
	readonly fallbackReason?: 'parse_error' | 'all_nodes' | 'indirect';
}

/**
 * Identifies which task data a Code node can read without executing its JavaScript.
 * Returns the detected data requirements and a fallback reason if they may be incomplete.
 */
export function analyzeCode(code: string): CodeAnalysis {
	const result = parser.parseUsedBuiltIns(code);
	if (!result.ok)
		return { ...BuiltInsParserState.newNeedsAllDataState(), fallbackReason: 'parse_error' };
	const state = result.result;
	if (state.needsAllNodes) return { ...state, fallbackReason: 'all_nodes' };
	if (state.indirect) return { ...state, fallbackReason: 'indirect' };
	return state;
}
