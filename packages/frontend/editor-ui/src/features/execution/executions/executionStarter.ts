import type { ExecutionRunBy } from '@n8n/api-types';
import type { WorkflowExecuteMode } from 'n8n-workflow';

/**
 * Modes in which the mode itself is the source when no account started the execution.
 * An `integrated` run comes from another workflow, an agent tool, an app or an MCP client,
 * and has no account when its caller has none.
 */
const SOURCE_MODES = ['webhook', 'trigger', 'error', 'cli', 'internal', 'integrated'] as const;

export type ExecutionSourceMode = (typeof SOURCE_MODES)[number];

/** Who or what started an execution, as the UI shows it. */
export type ExecutionStarter = ExecutionRunBy | { kind: 'source'; mode: ExecutionSourceMode };

const isSourceMode = (mode: WorkflowExecuteMode | undefined): mode is ExecutionSourceMode =>
	SOURCE_MODES.some((sourceMode) => sourceMode === mode);

/**
 * The account that started the execution. Without one, the source of the execution, so the
 * row does not look empty. Other modes stay blank: there, a missing account can also mean an
 * execution from before n8n recorded the account.
 */
export function executionStarter(
	runBy: ExecutionRunBy | undefined,
	mode: WorkflowExecuteMode | undefined,
): ExecutionStarter | undefined {
	if (runBy) return runBy;
	return isSourceMode(mode) ? { kind: 'source', mode } : undefined;
}
