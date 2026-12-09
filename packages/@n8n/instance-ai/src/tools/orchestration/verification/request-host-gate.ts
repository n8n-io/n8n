/**
 * Request host approval for verification runs.
 *
 * A verification run executes every node that the simulation plan does not
 * pin. Nodes that send HTTP requests call the host in their URL for real, so
 * verification calls a host only when the user allowed it. The decision uses
 * the same web access permission and host grants as `fetch-url`. A node whose
 * host the user did not allow, or whose host is known only at runtime, gets
 * simulated output instead.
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
import type {
	NodeSimulationVerdict,
	WorkflowBuildOutcome,
} from '../../../workflow-loop/workflow-loop-state';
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
	 * Host decisions already made in this verification call. One card asks
	 * about every pending host, but a later card can still come when the
	 * workflow changes between calls, so the decisions travel with each card.
	 */
	verificationHosts: z
		.object({
			approved: z.array(z.string()),
			denied: z.array(z.string()),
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

export type RequestHostGateResult =
	| {
			kind: 'suspend';
			payload: VerificationHostGateSuspendPayload;
			/** Nodes that are simulated whatever the user answers. */
			simulatedNodes: Array<{ nodeName: string; reason: string }>;
	  }
	| { kind: 'ready'; simulatedNodes: Array<{ nodeName: string; reason: string }> };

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
	const denied = new Set(suspendPayload?.verificationHosts?.denied ?? []);

	const card = suspendPayload?.domainAccess;
	if (resumeData && card) {
		// One decision covers every host that the card listed.
		const decidedHosts = new Set(card.requests?.map(({ host }) => host) ?? [card.host]);
		for (const host of decidedHosts) {
			const { proceed } = await applyDomainAccessResume({ resumeData, host, tracker, runId });
			if (proceed) approved.add(host);
			else denied.add(host);
		}
	}

	const simulatedNodes: Array<{ nodeName: string; reason: string }> = [];
	const pending: Array<RequestNode & { host: string }> = [];
	for (const node of requestNodes) {
		const { nodeName, host } = node;
		if (host === undefined) {
			simulatedNodes.push({
				nodeName,
				reason:
					'Request destination is known only at runtime, so verification did not send it. Simulated output was used',
			});
		} else if (permissionMode === 'blocked') {
			simulatedNodes.push({
				nodeName,
				reason: `An admin blocked web access, so verification did not call ${host}. Simulated output was used`,
			});
		} else if (
			permissionMode === 'always_allow' ||
			approved.has(host) ||
			tracker?.isHostAllowed(host, runId) === true
		) {
			continue;
		} else if (denied.has(host)) {
			simulatedNodes.push({
				nodeName,
				reason: `The user did not allow requests to ${host}, so verification did not call it. Simulated output was used`,
			});
		} else {
			pending.push({ ...node, host });
		}
	}

	if (pending.length > 0 && args.canAsk) {
		return {
			kind: 'suspend',
			payload: buildHostCard(pending, { approved: [...approved], denied: [...denied] }),
			simulatedNodes,
		};
	}

	for (const { nodeName, host } of pending) {
		simulatedNodes.push({
			nodeName,
			reason: `Requests to ${host} need the user's approval, which this run cannot ask for. Simulated output was used`,
		});
	}
	return { kind: 'ready', simulatedNodes };
}

function cardUrl(url: string): string {
	return url.length > MAX_CARD_URL_LENGTH ? `${url.slice(0, MAX_CARD_URL_LENGTH)}…` : url;
}

/**
 * One card for every pending host. Auto mode reviews a card only on the
 * first call of a tool, so a card per host would send all hosts after the
 * first one to the user without a review. The message names every node and
 * URL, because the approval review reads the message and not the card.
 */
function buildHostCard(
	pending: Array<RequestNode & { host: string }>,
	verificationHosts: { approved: string[]; denied: string[] },
): VerificationHostGateSuspendPayload {
	const requests: Array<{ url: string; host: string }> = [];
	const seen = new Set<string>();
	for (const { host, url } of pending) {
		const shown = cardUrl(url ?? host);
		const key = `${host}\n${shown}`;
		if (seen.has(key)) continue;
		seen.add(key);
		requests.push({ url: shown, host });
	}
	const hosts = [...new Set(pending.map(({ host }) => host))];
	const lines = pending.map(
		({ nodeName, host, url }) => `- "${nodeName}" node: ${cardUrl(url ?? host)}`,
	);
	return {
		requestId: nanoid(),
		message: `Workflow verification wants to call ${hosts.join(', ')}:\n${lines.join('\n')}`,
		severity: 'info',
		domainAccess: {
			url: requests[0].url,
			host: requests[0].host,
			...(requests.length > 1 ? { requests } : {}),
		},
		verificationHosts,
	};
}

/**
 * The build outcome with the given nodes simulated, for one verification
 * call. It is never persisted, so a later approval runs the node for real.
 */
export function withSimulatedRequestNodes(
	buildOutcome: WorkflowBuildOutcome,
	nodeSimulationPlan: NodeSimulationVerdict[],
	simulatedNodes: Array<{ nodeName: string; reason: string }>,
): WorkflowBuildOutcome & { nodeSimulationPlan: NodeSimulationVerdict[] } {
	if (simulatedNodes.length === 0) return { ...buildOutcome, nodeSimulationPlan };
	const reasons = new Map(simulatedNodes.map(({ nodeName, reason }) => [nodeName, reason]));
	const plan = nodeSimulationPlan.map(
		(verdict): NodeSimulationVerdict =>
			reasons.has(verdict.nodeName)
				? {
						nodeName: verdict.nodeName,
						verdict: 'simulate',
						reason: reasons.get(verdict.nodeName)!,
						confidence: 'high',
						source: 'deterministic',
					}
				: verdict,
	);
	const planned = new Set(plan.map((verdict) => verdict.nodeName));
	for (const [nodeName, reason] of reasons) {
		if (planned.has(nodeName)) continue;
		plan.push({
			nodeName,
			verdict: 'simulate',
			reason,
			confidence: 'high',
			source: 'deterministic',
		});
	}
	return { ...buildOutcome, nodeSimulationPlan: plan };
}
