import { Service } from '@n8n/di';

import type {
	ExecutionRedaction,
	ExecutionRedactionOptions,
	RedactableExecution,
} from './execution-redaction';

/** Removes the editor session that a waiting manual run stores, so no read hands it out. */
function hidePushSession(execution: RedactableExecution): void {
	if (execution.data) {
		delete execution.data.pushRef;
		delete execution.data.pushRefUserId;
	}
}

/**
 * Removes the encrypted identity that a run resolves its credentials as. Only the
 * engine reads it, from the database, so no read hands it out, whatever the policy.
 * With `keepOriginal`, the execution can hold the data of a run in progress, so the
 * function returns a shallow copy instead of a change in place.
 */
function hideRunIdentity(
	execution: RedactableExecution,
	keepOriginal: boolean | undefined,
): RedactableExecution {
	const executionData = execution.data?.executionData;
	const runtimeData = executionData?.runtimeData;
	if (!executionData || runtimeData?.credentials === undefined) return execution;

	if (!keepOriginal) {
		delete runtimeData.credentials;
		return execution;
	}

	const { credentials: _, ...runtimeDataWithoutIdentity } = runtimeData;
	return {
		...execution,
		data: {
			...execution.data,
			executionData: { ...executionData, runtimeData: runtimeDataWithoutIdentity },
		},
	};
}

@Service()
export class ExecutionRedactionServiceProxy implements ExecutionRedaction {
	private executionRedaction?: ExecutionRedaction;

	setExecutionRedaction(executionRedaction: ExecutionRedaction) {
		this.executionRedaction = executionRedaction;
	}

	async processExecution(
		execution: RedactableExecution,
		options: ExecutionRedactionOptions,
	): Promise<RedactableExecution> {
		hidePushSession(execution);
		const visible = hideRunIdentity(execution, options.keepOriginal);
		if (!this.executionRedaction) {
			return visible;
		}
		return await this.executionRedaction.processExecution(visible, options);
	}

	async processExecutions(
		executions: RedactableExecution[],
		options: ExecutionRedactionOptions,
	): Promise<void> {
		for (let i = 0; i < executions.length; i++) {
			hidePushSession(executions[i]);
			executions[i] = hideRunIdentity(executions[i], options.keepOriginal);
		}
		if (!this.executionRedaction) return;
		await this.executionRedaction.processExecutions(executions, options);
	}
}
