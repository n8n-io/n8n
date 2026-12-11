import { OnLifecycleEvent, type WorkflowExecuteAfterContext } from '@n8n/decorators';
import { Service } from '@n8n/di';

import { ScopeClient } from './scope-client';

/**
 * Closes the code sandbox group of an execution that succeeds, fails, starts to wait, or is
 * cancelled. The handler takes the events of the process from the time that this file loads.
 */
@Service()
export class CodeSandboxLifecycleHandler {
	constructor(private readonly scopeClient: ScopeClient) {}

	@OnLifecycleEvent('workflowExecuteAfter')
	closeExecutionGroup({ executionId }: WorkflowExecuteAfterContext): void {
		this.scopeClient.closeExecutionGroup(executionId);
	}
}
