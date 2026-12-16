import { OnLifecycleEvent, type WorkflowExecuteAfterContext } from '@n8n/decorators';
import { Service } from '@n8n/di';
import type { ExecutionStatus } from 'n8n-workflow';

import type { ExecutionStop } from './group-delete-sender';
import { ScopeClient } from './scope-client';

/** Returns how the execution stopped. An execution that waits can resume, and each other status is an end. */
function executionStopOf(status: ExecutionStatus): ExecutionStop {
	return status === 'waiting' ? 'waiting' : 'ended';
}

/**
 * Closes the code sandbox group of an execution that succeeds, fails, starts to wait, or is
 * cancelled. The handler takes the events of the process from the time that this file loads.
 */
@Service()
export class CodeSandboxLifecycleHandler {
	constructor(private readonly scopeClient: ScopeClient) {}

	@OnLifecycleEvent('workflowExecuteAfter')
	closeExecutionGroup({ executionId, runData }: WorkflowExecuteAfterContext): void {
		this.scopeClient.closeExecutionGroup(executionId, executionStopOf(runData.status));
	}
}
