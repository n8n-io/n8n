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

/** Nodes that keep their request URL in a parameter other than `url`. */
const URL_PARAMETER_BY_NODE_TYPE = new Map<string, string>([
	['n8n-nodes-base.graphql', 'endpoint'],
]);

export const verificationHostGateSuspendSchema = domainGatingSuspendSchema.extend({
	/**
	 * Host decisions already made in this verification call. The card handles
	 * one host at a time, so the decisions travel with each card.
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

function requestUrlParameter(node: WorkflowNode): unknown {
	const parameters = node.parameters;
	if (typeof parameters !== 'object' || parameters === null) return undefined;
	const key = URL_PARAMETER_BY_NODE_TYPE.get(baseNodeType(node.type)) ?? 'url';
	return (parameters as Record<string, unknown>)[key];
}

/**
 * Nodes that send a request when verification runs them for real. Disabled
 * nodes, triggers, simulated nodes and pinned nodes do not run, so they are
 * left out. A Code node that can reach the network is included without a host.
 */
export function collectRequestNodes(args: {
	workflow: WorkflowJSON;
	plan: NodeSimulationVerdict[];
	pinnedNodeNames: ReadonlySet<string>;
	/** Limits the result to these node names when set. */
	scope?: ReadonlySet<string>;
}): RequestNode[] {
	const { workflow, plan, pinnedNodeNames, scope } = args;
	const simulated = new Set(
		plan.filter((verdict) => verdict.verdict === 'simulate').map((verdict) => verdict.nodeName),
	);
	const nodes: RequestNode[] = [];
	for (const node of workflow.nodes ?? []) {
		const nodeName = node.name;
		if (!nodeName || node.disabled || isTriggerNodeType(node.type)) continue;
		if (scope && !scope.has(nodeName)) continue;
		if (simulated.has(nodeName) || pinnedNodeNames.has(nodeName)) continue;
		if (itemsForNode(workflow.pinData, nodeName) !== undefined) continue;

		if (isCodeNodeWithIo(node)) {
			nodes.push({ nodeName });
			continue;
		}
		const url = requestUrlParameter(node);
		if (typeof url !== 'string' || url.trim().length === 0) continue;
		nodes.push({ nodeName, url, host: resolveStaticRequestHost(url) });
	}
	return nodes;
}

export type RequestHostGateResult =
	| { kind: 'suspend'; payload: VerificationHostGateSuspendPayload }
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

	const decidedHost = suspendPayload?.domainAccess?.host;
	if (resumeData && decidedHost) {
		const { proceed } = await applyDomainAccessResume({
			resumeData,
			host: decidedHost,
			tracker,
			runId,
		});
		if (proceed) approved.add(decidedHost);
		else denied.add(decidedHost);
	}

	const simulatedNodes: Array<{ nodeName: string; reason: string }> = [];
	const pending: RequestNode[] = [];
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
			pending.push(node);
		}
	}

	const next = pending[0];
	if (next?.host !== undefined && args.canAsk) {
		return {
			kind: 'suspend',
			payload: {
				requestId: nanoid(),
				message: `Workflow verification wants to call ${next.host} from the "${next.nodeName}" node`,
				severity: 'info',
				domainAccess: { url: next.url ?? next.host, host: next.host },
				verificationHosts: { approved: [...approved], denied: [...denied] },
			},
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
