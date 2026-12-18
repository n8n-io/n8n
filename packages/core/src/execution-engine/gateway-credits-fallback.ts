import { isRecord } from '@n8n/utils/is-record';
import type {
	IExecuteData,
	INode,
	INodeCredentials,
	INodeCredentialsDetails,
	NodeExecutionHint,
	Workflow,
} from 'n8n-workflow';

/**
 * Gateway credits as a backup for a user's own credential.
 *
 * A credential slot with `__aiGatewayFallback: true` opts in. When the node (or a
 * sub-node of it, such as a chat model connected to an Agent) fails with an
 * authentication, quota, or rate-limit error, the engine runs the node again with
 * the slot switched to the managed Gateway credits credential.
 */

const GATEWAY_CREDITS_CREDENTIAL: INodeCredentialsDetails = {
	id: null,
	name: 'Gateway credits',
	__aiGatewayManaged: true,
};

/** Status codes that show that the credential itself cannot serve the request. */
const CREDENTIAL_FAILURE_STATUS_CODES = new Set([401, 402, 403, 429]);

const CREDENTIAL_FAILURE_MESSAGE =
	/invalid[\s_-]*(api[\s_-]*)?key|incorrect api key|api key not valid|unauthori[sz]ed|authentication|authorization failed|insufficient[\s_-]*quota|exceeded your current quota|quota exceeded|credit balance is too low|insufficient credits|payment required|rate[\s_-]*limit|too many requests|permission denied|forbidden/i;

/** How deep to follow `cause` links of wrapped errors. */
const MAX_ERROR_DEPTH = 5;

function hasFallbackSlot(node: INode): boolean {
	return getFallbackCredentialTypes(node).length > 0;
}

function getFallbackCredentialTypes(node: INode): string[] {
	if (node.disabled || !node.credentials) return [];
	return Object.entries(node.credentials)
		.filter(
			([, details]) =>
				details.__aiGatewayFallback === true && !details.__aiGatewayManaged && !!details.id,
		)
		.map(([credentialType]) => credentialType);
}

/**
 * Whether a node of the workflow has the Gateway credits backup turned on. When no
 * node has it, the engine runs the nodes without the backup logic.
 */
export function hasGatewayCreditsFallbackNodes(workflow: Workflow): boolean {
	return Object.values(workflow.nodes).some(hasFallbackSlot);
}

/**
 * The node and the sub-nodes it uses (chat models, tools, memory, and their own
 * sub-nodes) that have a credential slot with the Gateway credits backup turned on.
 */
export function getGatewayCreditsFallbackCandidates(workflow: Workflow, node: INode): INode[] {
	const candidates = hasFallbackSlot(node) ? [node] : [];
	for (const subNodeName of workflow.getParentNodes(node.name, 'ALL_NON_MAIN')) {
		const subNode = workflow.getNode(subNodeName);
		if (subNode && hasFallbackSlot(subNode)) candidates.push(subNode);
	}
	return candidates;
}

function toStatusCode(value: unknown): number | undefined {
	const code = typeof value === 'string' ? Number.parseInt(value, 10) : value;
	return typeof code === 'number' && Number.isInteger(code) ? code : undefined;
}

function getErrorChain(error: unknown): Array<Record<string, unknown>> {
	const chain: Array<Record<string, unknown>> = [];
	let current: unknown = error;
	while (isRecord(current) && chain.length < MAX_ERROR_DEPTH && !chain.includes(current)) {
		chain.push(current);
		current = current.cause;
	}
	return chain;
}

/**
 * Whether the error shows that the credential cannot serve the request: an invalid
 * key, no quota or credit left, no permission, or a rate limit.
 */
export function isCredentialFailure(error: unknown): boolean {
	return getErrorChain(error).some((entry) => {
		const response = isRecord(entry.response) ? entry.response : undefined;
		const statusCodes = [entry.httpCode, entry.status, entry.statusCode, response?.status].map(
			toStatusCode,
		);
		if (statusCodes.some((code) => code !== undefined && CREDENTIAL_FAILURE_STATUS_CODES.has(code)))
			return true;

		const message = typeof entry.message === 'string' ? entry.message : '';
		return CREDENTIAL_FAILURE_MESSAGE.test(message);
	});
}

/**
 * The error of the first output item, for a node that continues on fail and returns
 * the error as an item. Returns undefined when the first item has no error. A text
 * error becomes `{ message }`, so that `isCredentialFailure` can read it.
 */
export function getErrorItem(result: unknown): unknown {
	if (!isRecord(result) || !Array.isArray(result.data)) return undefined;
	const [firstOutput] = result.data;
	const firstItem: unknown = Array.isArray(firstOutput) ? firstOutput[0] : undefined;
	const json = isRecord(firstItem) && isRecord(firstItem.json) ? firstItem.json : undefined;
	const error = json?.error;
	if (error === undefined || error === null || error === false) return undefined;
	return typeof error === 'string' ? { message: error } : error;
}

/**
 * The candidates to switch after a failure. When the error names one of the
 * candidates (sub-node errors carry the sub-node), only that one is switched, so
 * that working credentials keep running on the user's own key. When the error names
 * only nodes that are not candidates (for example a memory, a tool, or a root node
 * with its own credential), no candidate is switched, because the error does not
 * come from a credential with the backup turned on.
 *
 * A root node without credentials (for example an Agent) wraps the errors of its
 * sub-nodes. Some of these errors do not name the sub-node, for example a rate limit
 * after the retries of the model, so a name of such a root node does not count.
 */
export function selectFailedCandidates(
	error: unknown,
	rootNode: INode,
	candidates: INode[],
): INode[] {
	const rootHasCredentials = Object.keys(rootNode.credentials ?? {}).length > 0;
	let namesOtherNode = false;
	for (const entry of getErrorChain(error)) {
		const failedName = isRecord(entry.node) ? entry.node.name : undefined;
		if (typeof failedName !== 'string') continue;
		const match = candidates.find((candidate) => candidate.name === failedName);
		if (match) return [match];
		if (failedName === rootNode.name && !rootHasCredentials) continue;
		namesOtherNode = true;
	}
	return namesOtherNode ? [] : candidates;
}

/**
 * Switches the opted-in credential slots of the given nodes to Gateway credits, for this
 * execution only. The node objects can be shared with other executions of the workflow
 * (for example from the cache of the published workflow), so they do not change. Instead,
 * this execution gets copies: in the node map of its `Workflow`, which sub-nodes read, and
 * on `executionData`, which the root node reads. Returns a function that restores them.
 */
export function switchToGatewayCredits(
	workflow: Workflow,
	executionData: IExecuteData,
	nodes: INode[],
): () => void {
	const restores: Array<() => void> = [];

	for (const node of nodes) {
		const credentialTypes = getFallbackCredentialTypes(node);
		if (credentialTypes.length === 0) continue;

		const switched: INodeCredentials = { ...node.credentials };
		for (const credentialType of credentialTypes) {
			switched[credentialType] = { ...GATEWAY_CREDITS_CREDENTIAL };
		}

		const inWorkflow = workflow.nodes[node.name];
		if (inWorkflow) {
			workflow.nodes[node.name] = { ...inWorkflow, credentials: switched };
			restores.push(() => {
				workflow.nodes[node.name] = inWorkflow;
			});
		}
		const executed = executionData.node;
		if (executed.name === node.name) {
			executionData.node = { ...executed, credentials: switched };
			restores.push(() => {
				executionData.node = executed;
			});
		}
	}

	return () => {
		for (const restore of restores.reverse()) restore();
	};
}

const FALLBACK_HINT_TEXT = 'used Gateway credits as a backup';

export function isGatewayCreditsFallbackHint(hint: NodeExecutionHint): boolean {
	return hint.message.includes(FALLBACK_HINT_TEXT);
}

export function buildGatewayCreditsFallbackHint(
	rootNode: INode,
	switchedNodes: INode[],
): NodeExecutionHint {
	const names = switchedNodes.map((node) => `"${node.name}"`).join(', ');
	const subject =
		switchedNodes.length === 1 && switchedNodes[0].name === rootNode.name
			? 'The credential of this node'
			: `The credential of ${names}`;
	return {
		message: `${subject} failed, so this run ${FALLBACK_HINT_TEXT}. Check the credential to run on your own key again.`,
		type: 'warning',
		location: 'outputPane',
	};
}
