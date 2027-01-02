import { formatRedactedError } from '@n8n/instance-ai/errors';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { truncate } from '@n8n/utils/string/truncate';
import type { INode, IRunExecutionData, ITaskData } from 'n8n-workflow';

const MAX_ERROR_LENGTH = 4_000;

type FailedNode = {
	name?: string;
	type?: string;
	error: string;
};

/** A node run and the result data of an execution hold an error in the same two fields. */
type ErrorSource = Pick<ITaskData, 'error' | 'redactedError'>;

/**
 * Finds the node that stopped a failed execution, and its error. The function
 * reads the error fields as they are, so call it after the execution data
 * redaction.
 */
export function findFailedNode(
	resultData: IRunExecutionData['resultData'],
	nodes: INode[],
): FailedNode | undefined {
	const { runData, lastNodeExecuted } = resultData;
	const nodesByName = new Map(nodes.map((node) => [node.name, node]));

	// The engine stops at the node that fails the execution, so that node goes
	// first. A node before it can also hold an error, for example a tool of an
	// AI Agent.
	const nodeNames = Object.keys(runData);
	if (lastNodeExecuted !== undefined) nodeNames.unshift(lastNodeExecuted);

	for (const name of nodeNames) {
		const node = nodesByName.get(name);
		if (!Object.hasOwn(runData, name)) continue;

		// A sub-node can have empty slots before its first run.
		const failedRun = runData[name].find(
			(run: ITaskData | null | undefined) =>
				run && hasError(run) && (!continuesOnError(node) || isCrashError(run)),
		);
		if (failedRun) return toFailedNode(failedRun, name, node);
	}

	// No node run holds the error, for example when the execution fails before
	// its first node starts.
	if (hasError(resultData)) {
		const node = lastNodeExecuted === undefined ? undefined : nodesByName.get(lastNodeExecuted);
		return toFailedNode(resultData, lastNodeExecuted, node);
	}

	return undefined;
}

function hasError(source: ErrorSource): boolean {
	return source.error !== undefined || source.redactedError !== undefined;
}

function isCrashError(source: ErrorSource): boolean {
	return (
		source.redactedError?.type === 'NodeCrashedError' || source.error?.name === 'NodeCrashedError'
	);
}

/** The engine keeps the error on the run of such a node, but the execution continues. */
function continuesOnError(node: INode | undefined): boolean {
	return (
		node?.continueOnFail === true ||
		node?.onError === 'continueRegularOutput' ||
		node?.onError === 'continueErrorOutput'
	);
}

function toFailedNode(
	source: ErrorSource,
	name: string | undefined,
	node: INode | undefined,
): FailedNode {
	return {
		...(name !== undefined && { name }),
		...(node && { type: node.type }),
		error: formatError(source),
	};
}

/**
 * A stored error is a plain object without its class, so the function reads
 * the fields by name. Scrub before truncating, so a cut token still matches the
 * secret patterns.
 */
function formatError({ error, redactedError }: ErrorSource): string {
	// Redaction keeps only the error type and the HTTP status code.
	if (redactedError) return formatRedactedError(redactedError);

	const parts: string[] = [];
	if (error?.message) parts.push(error.message);
	if (error?.description && error.description !== error.message) parts.push(error.description);
	if (error && 'messages' in error && Array.isArray(error.messages) && error.messages.length > 0) {
		parts.push(`Details: ${error.messages.join(' | ')}`);
	}

	return truncate(scrubSecretsInText(parts.join(' — ') || 'Unknown error'), MAX_ERROR_LENGTH);
}
