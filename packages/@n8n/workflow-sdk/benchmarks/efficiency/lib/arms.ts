import type { McpProtocol } from './session';

export interface Arm {
	name: string;
	/**
	 * Where the instruction text, the node type definitions and the search
	 * results come from: the frozen measurements of the baseline commit, or
	 * the current tree.
	 */
	artifacts: 'baseline' | 'tree';
	/** Options for `generateWorkflowCode` that select the SDK syntax of the arm. */
	codegenOptions: Record<string, unknown>;
	/** The agent writes the SDK import line. Instance AI runs the file, so it needs the line. */
	importLine: { mcp: boolean; instanceAi: boolean };
	mcp: McpProtocol;
}

export const ARMS: Record<string, Arm> = {
	/** The SDK and the instructions at the baseline commit. */
	legacy: {
		name: 'legacy',
		artifacts: 'baseline',
		codegenOptions: { syntax: 'object' },
		importLine: { mcp: true, instanceAi: true },
		mcp: { nodeConfigCheck: true, separateValidate: true },
	},
	/** The current tree: compact call form, compact definitions and instructions. */
	compact: {
		name: 'compact',
		artifacts: 'tree',
		// An agent that builds a new workflow uses the default node versions,
		// so it leaves the version out.
		codegenOptions: { syntax: 'compact', isLatestVersion: () => true },
		importLine: { mcp: false, instanceAi: true },
		mcp: { nodeConfigCheck: false, separateValidate: false },
	},
};
