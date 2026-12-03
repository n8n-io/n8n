// oxlint-disable typescript/no-deprecated
/* eslint-disable @typescript-eslint/no-explicit-any */

import { OutboundHttp } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import type {
	INode,
	IRequestOptions,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';

import { answerWithRequestGuard } from './request-guard';
import { addTraceHeaders } from './trace-headers';

/**
 * @deprecated This is only used by legacy request helpers, that are also deprecated
 */
export async function proxyRequestToAxios(
	workflow: Workflow | undefined,
	additionalData: IWorkflowExecuteAdditionalData | undefined,
	node: INode | undefined,
	uriOrObject: string | IRequestOptions,
	options?: IRequestOptions,
): Promise<any> {
	const configObject: IRequestOptions =
		typeof uriOrObject === 'string' ? { uri: uriOrObject, ...options } : (uriOrObject ?? {});

	if (additionalData && node) addTraceHeaders(configObject, additionalData, node);

	// The guard of an agent test chat answers the request, or leaves it to the network.
	const guarded = await answerWithRequestGuard(additionalData, node, {
		library: 'legacy',
		options: configObject,
	});
	if (guarded !== undefined) return guarded;

	const client = Container.get(OutboundHttp).requests();

	return await client.requestLegacy(configObject, {
		onFetched: async () => {
			await additionalData?.hooks?.runHook('nodeFetchedData', [workflow?.id, node]);
		},
	});
}
