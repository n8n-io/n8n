// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type { UnpublishedWorkflowsReminderWorkflowStatus } from '@n8n/api-types';
import {
	ERROR_TRIGGER_NODE_TYPE,
	EVALUATION_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPES,
	isTriggerNodeType,
	type ExecutionStatus,
	type INode,
} from 'n8n-workflow';

/**
 * Triggers that never start a workflow on their own, so publishing does not help them.
 * An error workflow runs without a publish. The legacy Start node (before n8n 1.0) runs only
 * on Execute and cannot be published, so its workflows are left out. The removed Manual Chat
 * Trigger can still be in old workflows, and it cannot run anymore. Both are legacy nodes with no
 * exported constant, so their type names are written here.
 */
const IGNORED_TRIGGER_TYPES = new Set([
	ERROR_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	EVALUATION_TRIGGER_NODE_TYPE,
	'n8n-nodes-base.start',
	'@n8n/n8n-nodes-langchain.manualChatTrigger',
]);

export type WorkflowTrigger = {
	/** The trigger node that names the workflow start in the prompt. */
	name: string;
	/** `true` when the workflow has a trigger that runs without a click on Execute. */
	isReal: boolean;
};

/** The trigger of a workflow, or `undefined` when no enabled node can start it. */
export function findWorkflowTrigger(nodes: INode[]): WorkflowTrigger | undefined {
	const triggers = nodes.filter(
		(node) =>
			!node.disabled && isTriggerNodeType(node.type) && !IGNORED_TRIGGER_TYPES.has(node.type),
	);
	const real = triggers.find((node) => !MANUAL_TRIGGER_NODE_TYPES.includes(node.type));
	if (real) return { name: real.name, isReal: true };
	const [manual] = triggers;
	return manual ? { name: manual.name, isReal: false } : undefined;
}

/** The test run that decides the reminder status of a workflow. */
export type DecidingTestRun = {
	status: ExecutionStatus;
	/** `true` for a run of the whole workflow, `false` for a run of single steps. */
	isFull: boolean;
	/** `true` when the run tested the version of the workflow that is saved now. */
	testedCurrentVersion: boolean;
	/** When the run finished. */
	testedAt: Date;
	usedPinData: boolean;
};

/**
 * The reminder status from the deciding test run, the trigger, and the pinned data.
 * `ready` and `manualOnly` need a passed full run of the current version without pinned data.
 * Any other passed run needs one more full test.
 */
export function toUnpublishedWorkflowsReminderStatus(
	run: DecidingTestRun,
	trigger: WorkflowTrigger,
	hasPinData: boolean,
): UnpublishedWorkflowsReminderWorkflowStatus | undefined {
	if (run.status === 'error' || run.status === 'crashed') return 'failed';
	if (run.status !== 'success') return undefined;
	if (!run.isFull || !run.testedCurrentVersion || hasPinData) return 'needsTest';
	return trigger.isReal ? 'ready' : 'manualOnly';
}
// EOF Experiment cleanup
