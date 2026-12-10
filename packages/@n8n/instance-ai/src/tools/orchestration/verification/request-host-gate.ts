/**
 * Request host approval for verification runs.
 *
 * A verification run executes every node that the simulation plan does not
 * pin. Nodes that send HTTP requests call the host in their URL for real, so
 * verification calls a host only when the user allowed it. The decision uses
 * the same web access permission and host grants as `fetch-url`. A node whose
 * destination is known only at runtime needs an approval for each call. When
 * the user does not approve, verification does not run.
 */

import type { InstanceAiPermissionMode } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import type { WorkflowJSON } from '@n8n/workflow-sdk';
import { isTriggerNodeType } from 'n8n-workflow';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import type { DomainAccessTracker } from '../../../domain-access';
import { applyDomainAccessResume, domainGatingSuspendSchema } from '../../../domain-access';
import { itemsForNode } from '../../../utils/node-keyed-items';
import type { NodeSimulationVerdict } from '../../../workflow-loop/workflow-loop-state';
import {
	baseNodeType,
	isCodeNodeWithIo,
} from '../../workflows/classify-node-destructiveness.service';

type WorkflowNode = WorkflowJSON['nodes'][number];

/** Keeps a long URL expression from filling the card and the approval review. */
const MAX_CARD_URL_LENGTH = 500;

/** Nodes that keep their request URL in a parameter other than `url`. */
const URL_PARAMETER_BY_NODE_TYPE = new Map<string, string>([
	['n8n-nodes-base.graphql', 'endpoint'],
	['@n8n/n8n-nodes-langchain.mcpClient', 'endpointUrl'],
	['n8n-nodes-base.rssFeedReadTrigger', 'feedUrl'],
]);

/** Polling triggers that read a URL from their parameters. A manual run without trigger input polls it. */
const URL_POLLING_TRIGGER_TYPES = new Set(['n8n-nodes-base.rssFeedReadTrigger']);

const HTTP_REQUEST_NODE_TYPE = 'n8n-nodes-base.httpRequest';

export const verificationHostGateSuspendSchema = domainGatingSuspendSchema.extend({
	/**
	 * Approvals already given in this verification call. One card asks about
	 * every pending request, but a later card can still come when the workflow
	 * changes between calls, so the approvals travel with each card.
	 */
	verificationHosts: z
		.object({
			approved: z.array(z.string()),
			/** Keys of runtime destinations that the user approved for this call. */
			approvedRuntime: z.array(z.string()).optional(),
			/** Keys of the runtime destinations that the current card lists. */
			pendingRuntime: z.array(z.string()).optional(),
		})
		.optional(),
});

export type VerificationHostGateSuspendPayload = z.infer<typeof verificationHostGateSuspendSchema>;

export interface RequestNode {
	nodeName: string;
	/** The URL as configured, for the approval card. */
	url?: string;
	/** Undefined when the host is known only at runtime. */
	host?: string;
}

/**
 * The hostname of a request URL parameter. For an expression, the host must
 * be in the static text before the first `{{`, and a `/`, `?` or `#` must end
 * it there, so that the expression cannot change it.
 */
export function resolveStaticRequestHost(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	let text = value.trim();
	if (text.startsWith('=')) {
		text = text.slice(1).trim();
		const expressionStart = text.indexOf('{{');
		if (expressionStart !== -1) {
			const origin = /^https?:\/\/[^/?#\\\s{}]+[/?#\\]/i.exec(text.slice(0, expressionStart));
			if (!origin) return undefined;
			text = origin[0];
		}
	}
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return undefined;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
	return url.hostname.length > 0 ? url.hostname : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/** Every URL that the node sends a request to: its request URL, and the proxy of an HTTP Request. */
function requestUrls(node: WorkflowNode): string[] {
	if (!isRecord(node.parameters)) return [];
	const nodeType = baseNodeType(node.type);
	const url = nonEmptyString(node.parameters[URL_PARAMETER_BY_NODE_TYPE.get(nodeType) ?? 'url']);
	const options = node.parameters.options;
	const proxy =
		nodeType === HTTP_REQUEST_NODE_TYPE && isRecord(options)
			? nonEmptyString(options.proxy)
			: undefined;
	return [url, proxy].filter((value): value is string => value !== undefined);
}

/**
 * Nodes that send a request when verification runs them for real. Disabled
 * nodes, simulated nodes and pinned nodes do not run, so they are left out.
 * Triggers are left out too, except a polling trigger that the run starts
 * without trigger input. A Code node that can reach the network is included
 * without a host. A node with a proxy is included once for each destination.
 */
export function collectRequestNodes(args: {
	workflow: WorkflowJSON;
	plan: NodeSimulationVerdict[];
	pinnedNodeNames: ReadonlySet<string>;
	/** Limits the result to these node names when set. */
	scope?: ReadonlySet<string>;
	/** True when the call gives trigger input, so the run pins the trigger instead of polling it. */
	hasTriggerInput?: boolean;
}): RequestNode[] {
	const { workflow, plan, pinnedNodeNames, scope, hasTriggerInput = false } = args;
	const simulated = new Set(
		plan.filter((verdict) => verdict.verdict === 'simulate').map((verdict) => verdict.nodeName),
	);
	const nodes: RequestNode[] = [];
	for (const node of workflow.nodes ?? []) {
		const nodeName = node.name;
		if (!nodeName || node.disabled) continue;
		if (
			isTriggerNodeType(node.type) &&
			(hasTriggerInput || !URL_POLLING_TRIGGER_TYPES.has(node.type))
		) {
			continue;
		}
		if (scope && !scope.has(nodeName)) continue;
		if (simulated.has(nodeName) || pinnedNodeNames.has(nodeName)) continue;
		if (itemsForNode(workflow.pinData, nodeName) !== undefined) continue;

		if (isCodeNodeWithIo(node)) {
			nodes.push({ nodeName });
			continue;
		}
		for (const url of requestUrls(node)) {
			nodes.push({ nodeName, url, host: resolveStaticRequestHost(url) });
		}
	}
	return nodes;
}

/** Identifies a runtime destination, so that an approval does not cover a changed node. */
function runtimeKey({ nodeName, url }: RequestNode): string {
	return `${nodeName}\n${url ?? ''}`;
}

export type RequestHostGateResult =
	| { kind: 'suspend'; payload: VerificationHostGateSuspendPayload }
	| { kind: 'blocked'; reason: string; guidance: string }
	| { kind: 'ready' };

export async function gateRequestHosts(args: {
	requestNodes: RequestNode[];
	permissionMode?: InstanceAiPermissionMode;
	tracker?: DomainAccessTracker;
	runId?: string;
	resumeData?: { approved: boolean; domainAccessAction?: string } | null;
	suspendPayload?: VerificationHostGateSuspendPayload;
	/** False when this call cannot show an approval card. */
	canAsk: boolean;
}): Promise<RequestHostGateResult> {
	const { requestNodes, permissionMode, tracker, runId, resumeData, suspendPayload } = args;
	const approved = new Set(suspendPayload?.verificationHosts?.approved ?? []);
	const approvedRuntime = new Set(suspendPayload?.verificationHosts?.approvedRuntime ?? []);

	if (requestNodes.length === 0) return { kind: 'ready' };
	if (permissionMode === 'blocked') {
		return {
			kind: 'blocked',
			reason: 'request_host_blocked',
			guidance:
				'Verification was not run because an admin blocked web access and the workflow sends requests. ' +
				'Do not retry verification. Tell the user that the workflow was not tested.',
		};
	}

	const card = suspendPayload?.domainAccess;
	if (resumeData && card) {
		if (!resumeData.approved) {
			return {
				kind: 'blocked',
				reason: 'request_host_denied',
				guidance:
					'Verification was not run because the user did not allow the requests that the workflow sends. ' +
					'Tell the user that the workflow was not tested. Retry verification only when the user asks for it.',
			};
		}
		// One decision covers every request that the card listed.
		const decidedHosts = new Set(
			card.requests?.flatMap(({ host }) => (host === undefined ? [] : [host])) ??
				(card.host ? [card.host] : []),
		);
		for (const host of decidedHosts) {
			await applyDomainAccessResume({ resumeData, host, tracker, runId });
			approved.add(host);
		}
		for (const key of suspendPayload?.verificationHosts?.pendingRuntime ?? []) {
			approvedRuntime.add(key);
		}
	}

	const allowsEveryHost = permissionMode === 'always_allow' || tracker?.isAllDomainsApproved();
	const pending = requestNodes.filter((node) => {
		if (allowsEveryHost) return false;
		if (node.host === undefined) return !approvedRuntime.has(runtimeKey(node));
		return !approved.has(node.host) && tracker?.isHostAllowed(node.host, runId) !== true;
	});
	if (pending.length === 0) return { kind: 'ready' };

	if (!args.canAsk) {
		return {
			kind: 'blocked',
			reason: 'request_host_needs_approval',
			guidance:
				'Verification was not run because the workflow sends requests that need the user to approve them, ' +
				'and this run cannot ask. Do not retry verification. Tell the user that the workflow was not tested.',
		};
	}
	return {
		kind: 'suspend',
		payload: buildHostCard(pending, {
			approved: [...approved],
			approvedRuntime: [...approvedRuntime],
		}),
	};
}

function cardUrl(url: string): string {
	return url.length > MAX_CARD_URL_LENGTH ? `${url.slice(0, MAX_CARD_URL_LENGTH)}…` : url;
}

/** What the card shows for a request: its URL, or a note for a Code node. */
function describeRequest({ nodeName, url, host }: RequestNode): string {
	if (url !== undefined) return cardUrl(url);
	return host ?? `Code node "${nodeName}" (any destination)`;
}

/**
 * One card for every pending request. Auto mode reviews a card only on the
 * first call of a tool, so a card per host would send all hosts after the
 * first one to the user without a review. The message names every node and
 * URL, because the approval review reads the message and not the card. A
 * runtime destination has no host in the card, so the card offers no
 * persistent approval for it.
 */
function buildHostCard(
	pending: RequestNode[],
	verificationHosts: { approved: string[]; approvedRuntime: string[] },
): VerificationHostGateSuspendPayload {
	const requests: Array<{ url: string; host?: string }> = [];
	const seen = new Set<string>();
	for (const node of pending) {
		const shown = describeRequest(node);
		const key = `${node.host ?? ''}\n${shown}`;
		if (seen.has(key)) continue;
		seen.add(key);
		requests.push(node.host === undefined ? { url: shown } : { url: shown, host: node.host });
	}
	const hosts = [...new Set(pending.flatMap(({ host }) => (host === undefined ? [] : [host])))];
	const pendingRuntime = pending.filter(({ host }) => host === undefined).map(runtimeKey);
	const target =
		pendingRuntime.length > 0
			? 'send requests whose destination is known only at runtime'
			: `call ${hosts.join(', ')}`;
	const lines = pending.map((node) => `- "${node.nodeName}" node: ${describeRequest(node)}`);
	const single = requests.length === 1 && requests[0].host !== undefined;
	return {
		requestId: nanoid(),
		message: `Workflow verification wants to ${target}:\n${lines.join('\n')}`,
		severity: 'info',
		domainAccess: {
			url: requests[0].url,
			host: hosts[0] ?? '',
			...(single ? {} : { requests }),
		},
		verificationHosts: { ...verificationHosts, pendingRuntime },
	};
}
