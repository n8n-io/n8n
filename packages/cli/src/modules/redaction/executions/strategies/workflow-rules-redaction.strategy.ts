import { Service } from '@n8n/di';
import type { INodeExecutionData, ITaskDataConnections, ITaskMetadata } from 'n8n-workflow';

import type { RedactableExecution } from '@n8n/backend-services';

import type {
	IExecutionRedactionStrategy,
	RedactionContext,
} from '../execution-redaction.interfaces';
import {
	buildMatchers,
	collectValues,
	compileRules,
	redactJson,
	redactStrings,
} from './redaction-rules';

/**
 * Applies the workflow's `redactionRules`: replaces the value of each marked field,
 * each copy of such a value and each pattern match with `[redacted]`. The rest of
 * the data stays, so this strategy never sets `redactionInfo.isRedacted`.
 */
@Service()
export class WorkflowRulesRedactionStrategy implements IExecutionRedactionStrategy {
	readonly name = 'workflow-rules-redaction';

	requiresRedaction(_execution: RedactableExecution, _context: RedactionContext): boolean {
		// Always clone under `keepOriginal`: `apply` must never change live engine data.
		return true;
	}

	async apply(execution: RedactableExecution, context: RedactionContext): Promise<void> {
		const { fieldNames, pattern } = compileRules(execution.workflowData.settings?.redactionRules);
		const { resultData, executionData } = execution.data;
		const tasks = Object.values(resultData.runData ?? {}).flat();
		const stack = executionData?.nodeExecutionStack ?? [];

		// ponytail: `item.binary` stays as it is. Upgrade path: rules for file names and content.
		const items = [
			...tasks.flatMap((task) => [...this.itemsOf(task.data), ...this.itemsOf(task.inputOverride)]),
			...stack.flatMap((executeData) => this.itemsOf(executeData.data)),
			...Object.values(executionData?.waitingExecution ?? {}).flatMap((runIndexMap) =>
				Object.values(runIndexMap).flatMap((connections) => this.itemsOf(connections)),
			),
		];

		// The live push sees one node per call, so it passes the values of earlier nodes.
		const values = context.knownValues ?? new Set<string>();
		// Highlighted data (`$execution.customData`) holds node payload under user-defined keys.
		const highlighted = [resultData.metadata, execution.customData];
		for (const item of items) collectValues(item.json, fieldNames, values);
		for (const data of highlighted) collectValues(data, fieldNames, values);
		const matchers = buildMatchers(values, pattern);

		for (const item of items) {
			redactJson(item.json, fieldNames, matchers);
			redactStrings(item.error, matchers);
		}
		for (const task of tasks) {
			redactStrings(task.error, matchers);
			this.redactTaskMetadata(task.metadata);
		}
		redactStrings(resultData.error, matchers);
		for (const data of highlighted) redactJson(data, fieldNames, matchers);

		// ponytail: the removal of agent data below is a copy of `FullItemRedactionStrategy`.
		// Upgrade path: one shared helper, if this ships.
		for (const nodeContext of Object.values(executionData?.contextData ?? {})) {
			delete nodeContext.agentInvocations;
		}
		// Loop Over Items keeps copies of items in its context.
		redactStrings(executionData?.contextData, matchers);
		for (const executeData of stack) this.redactTaskMetadata(executeData.metadata);
		for (const taskMetadataList of Object.values(executionData?.metadata ?? {})) {
			for (const taskMetadata of taskMetadataList) this.redactTaskMetadata(taskMetadata);
		}

		execution.data.redactionInfo = {
			...execution.data.redactionInfo,
			isRedacted: false,
			reason: 'workflow_redaction_rules',
			canReveal: context.userCanReveal,
			partial: true,
		};
	}

	/** As in `FullItemRedactionStrategy`: a response does not need the AI Agent's sub-node data. */
	private redactTaskMetadata(metadata: ITaskMetadata | undefined): void {
		if (metadata) delete metadata.subNodeExecutionData;
	}

	private itemsOf(connections: ITaskDataConnections | undefined): INodeExecutionData[] {
		return Object.values(connections ?? {})
			.flat(2)
			.filter((item) => !!item);
	}
}
