import { UUID_V7_PATTERN } from '@n8n/constants';
import type { WorkflowEngineType } from 'n8n-workflow';

// Kept apart from `executions.utils.ts`, so stores can import it without its store and component imports.

/**
 * Check whether an execution ID belongs to engine v2.
 *
 * The ID shape names the engine, as in the backend: engine v2 uses a UUID v7,
 * and v1 uses a number. No push message or REST response names the engine.
 */
export function isEngineV2ExecutionId(executionId: string): boolean {
	return UUID_V7_PATTERN.test(executionId);
}

/** The engine that ran an execution, read from its ID. */
export function getExecutionEngine(executionId: string): WorkflowEngineType {
	return isEngineV2ExecutionId(executionId) ? 'v2' : 'v1';
}
