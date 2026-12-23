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
	/** Keep all task data if the code can read more than the flags indicate. */
	readonly fallbackReason?: 'parse_error' | 'all_nodes' | 'indirect';
}

export function analyzeCode(code: string): CodeAnalysis {
	const result = parser.parseUsedBuiltIns(code);
	if (!result.ok)
		return { ...BuiltInsParserState.newNeedsAllDataState(), fallbackReason: 'parse_error' };
	const state = result.result;
	if (state.needsAllNodes) return { ...state, fallbackReason: 'all_nodes' };
	if (state.indirect) return { ...state, fallbackReason: 'indirect' };
	return state;
}
