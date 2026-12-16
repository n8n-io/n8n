/** The causes of the "Won't execute" filter of the workflows list, in menu and callout order. */
export const WORKFLOW_EXECUTION_BLOCK_CAUSES = [
	'restrictedNode',
	'restrictedCredential',
	'missingCredential',
	'credentialNeedsSetup',
] as const;

export type WorkflowExecutionBlockCause = (typeof WORKFLOW_EXECUTION_BLOCK_CAUSES)[number];

/**
 * Keeps only the known causes, in their canonical order. The backend rejects the whole list
 * request when one value is unknown, so a stale URL must not reach it.
 */
export function parseExecutionBlockCauses(
	values: readonly string[],
): WorkflowExecutionBlockCause[] {
	return WORKFLOW_EXECUTION_BLOCK_CAUSES.filter((cause) => values.includes(cause));
}

/**
 * The number of listed workflows that each selected cause matches. The workflows list returns it
 * with the "Won't execute" filter, so the callout names only the causes the list contains.
 */
export type WorkflowExecutionBlockCounts = Partial<Record<WorkflowExecutionBlockCause, number>>;
