import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';

import { INTEGRATION_ERROR_CODES } from './integration-error-codes';
import { integrationError, type IntegrationErrorResponse } from './integration-helpers';
import type { IntegrationToolConnectionDescriptor } from './integration-tool-types';
import { AgentConnectionService } from '../agent-connection.service';
import {
	integrationCapabilityId,
	integrationUsageKey,
} from '../utils/extract-agent-resource-usages';
import { agentRunAccountId, getRunOperationContext } from '../utils/run-operation-context';

/**
 * A channel credential lets the agent reach n8n, but each capability
 * (`search_users`, `send_dm`) is a separate reach into the platform. When the
 * channel lists `enabledCapabilities`, a published run must hold the connection
 * grant for the capability it runs; the run refuses the rest.
 *
 * Returns an error response to show the model, or `undefined` to allow the run.
 * It allows every capability when the channel sets no list, when the run acts
 * as no agent account (a draft or a test chat), and when enforcement is off.
 */
export async function checkIntegrationCapability(params: {
	descriptor: IntegrationToolConnectionDescriptor;
	capability: string;
	hostContext: unknown;
}): Promise<IntegrationErrorResponse | undefined> {
	const { descriptor, capability, hostContext } = params;
	if (!descriptor.enabledCapabilities) return undefined;

	const runCtx = getRunOperationContext(hostContext);
	const accountId = agentRunAccountId(runCtx);
	if (!accountId) return undefined;

	const type = descriptor.integration.type;
	const connections = Container.get(AgentConnectionService);
	try {
		await connections.clear(
			accountId,
			{
				resourceType: 'integration',
				resourceIds: [integrationCapabilityId(type, capability)],
				usageKey: integrationUsageKey(type),
			},
			runCtx,
		);
		return undefined;
	} catch (error) {
		if (error instanceof UserError) {
			return integrationError(
				INTEGRATION_ERROR_CODES.PERMISSION_NOT_GRANTED,
				`This agent cannot run "${capability}" on ${type}. A builder must add this capability to the channel.`,
			);
		}
		throw error;
	}
}
