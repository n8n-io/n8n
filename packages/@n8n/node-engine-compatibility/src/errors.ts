import { UnexpectedError, UserError } from '@n8n/errors';

const quote = (names: string[]) => names.map((name) => `"${name}"`).join(', ');

/**
 * Thrown when a v1 workflow uses a construct the converter does not (yet)
 * support. Caused by user-provided workflow content, hence a `UserError`.
 */
export class UnsupportedWorkflowError extends UserError {}

/** Only the caller knows which of several triggers fired. */
export class AmbiguousTriggerError extends UserError {
	constructor(nodeNames: string[]) {
		super(
			`This workflow has ${nodeNames.length} triggers (${quote(nodeNames)}), so the trigger that fired must be named.`,
		);
	}
}

export class NotATriggerError extends UserError {
	constructor(nodeName: string, nodeType: string) {
		super(`Node "${nodeName}" (${nodeType}) is not a trigger, so nothing can start from it.`);
	}
}

export class UnknownTriggerError extends UserError {
	constructor(nodeName: string) {
		super(`This workflow has no enabled node named "${nodeName}" to start from.`);
	}
}

export class UnsupportedConnectionTypeError extends UnsupportedWorkflowError {
	constructor(nodeName: string, connectionType: string) {
		super(
			`Node "${nodeName}" has a "${connectionType}" connection, which is not supported. A node reached over a "main" connection cannot also be a sub-node.`,
		);
	}
}

export class UnsupportedCycleError extends UserError {
	constructor(nodeNames: string[]) {
		super(
			`The cycle involving ${quote(nodeNames)} is not supported yet. Only Split In Batches loops are currently supported.`,
		);
	}
}

export class UnsupportedLoopEntryError extends UserError {
	constructor(memberNames: string[], entryNames: string[]) {
		super(
			`The loop formed by ${quote(memberNames)} must be entered only through its Split In Batches node, but its entry points are: ${quote(entryNames)}.`,
		);
	}
}

export class UnsupportedStepTypeError extends UserError {
	constructor(stepType: string) {
		super(`V1StepExecutor only handles 'v1-node' steps, got '${stepType}'`);
	}
}

export class MalformedStepConfigError extends UserError {
	constructor(stepName: string) {
		super(`Step "${stepName}" has a missing or malformed v1-node config`);
	}
}

export class UnsupportedNodeTypeError extends UserError {
	constructor(nodeType: string) {
		super(`Node type "${nodeType}" has no execute method and cannot run as a step`);
	}
}

export class VmExpressionEngineRequiredError extends UnexpectedError {
	constructor() {
		super(
			'V1StepExecutor requires an isolated expression engine (vm or quickjs). Initialize it via `Expression.initExpressionEngine()` before executing steps.',
		);
	}
}

export class EngineRequestNotSupportedError extends UserError {
	constructor(nodeType: string) {
		super(
			`Node type "${nodeType}" returned a result that engine v2 cannot use. Only a node with tools can ask the engine to run other nodes, and each request must be a valid tool call.`,
		);
	}
}

export class UnknownActionTargetError extends UnexpectedError {
	constructor(nodeName: string, targetName: string) {
		super(
			`Node "${nodeName}" asked to run "${targetName}", but "${targetName}" is not a tool of "${nodeName}".`,
		);
	}
}

export class UnknownActionItemError extends UnexpectedError {
	constructor(nodeName: string, targetName: string, itemIndex: number, itemCount: number) {
		super(
			`Node "${nodeName}" asked to run "${targetName}" for input item ${itemIndex}, but "${nodeName}" has ${itemCount} input items.`,
		);
	}
}

/** A wait that engine v2 cannot end yet. */
export class UnsupportedWaitError extends UserError {
	constructor(nodeName: string, waitsFor: 'a sub-execution' | 'an approval') {
		super(
			waitsFor === 'a sub-execution'
				? `Node "${nodeName}" waits for a sub-workflow that is itself waiting, and engine v2 cannot end that wait yet.`
				: `Node "${nodeName}" sends a message and waits, and engine v2 cannot end that wait yet.`,
		);
	}
}

export class MissingResumeSecretError extends UserError {
	constructor(nodeName: string) {
		super(
			`Node "${nodeName}" needs a signed resume URL or approval callback, but engine v2 has no resume secret to sign it`,
		);
	}
}

export class UnendingWaitError extends UserError {
	constructor(nodeName: string) {
		super(
			`Node "${nodeName}" waits with no time limit and does not accept a resume request, so nothing can end the wait`,
		);
	}
}

export class InlineSubWorkflowError extends UserError {
	constructor(nodeName: string) {
		super(
			`Node "${nodeName}" calls a sub-workflow that is not stored in the database. Engine v2 runs sub-workflows from the database only.`,
		);
	}
}

export class RepeatedSubWorkflowCallError extends UserError {
	constructor(nodeName: string) {
		super(
			`Node "${nodeName}" calls a sub-workflow more than once. Engine v2 runs one sub-workflow for each run of a node: use "Run once for all items", or Loop Over Items.`,
		);
	}
}

/**
 * A node other than the Execute Sub-workflow node called `executeWorkflow`. The
 * node runs again from the top when the sub-execution ends, which is safe only
 * for a node whose work before the call has no side effect.
 */
export class UnsupportedSubWorkflowCallerError extends UserError {
	constructor(nodeName: string, nodeType: string) {
		super(
			`Node "${nodeName}" (${nodeType}) calls a sub-workflow. Engine v2 runs sub-workflows from the Execute Sub-workflow node only.`,
		);
	}
}

/** The node asked to wait until a value that is not a date, so no deadline can be declared. */
export class InvalidWaitDateError extends UserError {
	constructor(nodeName: string) {
		super(`Node "${nodeName}" asked to wait until a date that is not valid`);
	}
}

/**
 * The node did not throw, but its first output item is an error. v1 runs such
 * a node again when Retry On Fail is on, so the step reports the item as a
 * failure and the engine retries it.
 */
export class ErrorItemOutputError extends UserError {
	constructor(nodeName: string, error: unknown) {
		super(`Node "${nodeName}" returned an error item: ${describeErrorItem(error)}`);
	}
}

function describeErrorItem(error: unknown): string {
	if (typeof error === 'string') return error;
	if (typeof error === 'object' && error !== null && 'message' in error) {
		const { message } = error;
		if (typeof message === 'string') return message;
	}
	return 'unknown error';
}
