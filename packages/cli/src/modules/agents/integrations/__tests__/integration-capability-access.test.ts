import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { Principal } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { AgentConnectionService } from '../../agent-connection.service';
import { withAgentAccount } from '../../utils/run-operation-context';
import { checkIntegrationCapability } from '../integration-capability-access';
import type { IntegrationToolConnectionDescriptor } from '../integration-tool-types';

const accountPrincipal = mock<Principal>({ id: 'account-1' });

function descriptor(enabledCapabilities?: string[]): IntegrationToolConnectionDescriptor {
	return {
		integration: { type: 'slack', credentialId: 'cred-1' },
		integrationConnectionId: 'slack:cred-1',
		contextToolName: 'slack_context',
		actionToolName: 'slack_action',
		contextQueries: [],
		actions: [],
		contextToolDefinitions: [],
		actionToolDefinitions: [],
		...(enabledCapabilities ? { enabledCapabilities } : {}),
	} as IntegrationToolConnectionDescriptor;
}

describe('checkIntegrationCapability', () => {
	const connections = mock<AgentConnectionService>();
	const accountRunContext = withAgentAccount({}, accountPrincipal);

	beforeEach(() => {
		vi.resetAllMocks();
		Container.set(AgentConnectionService, connections);
	});

	it('allows every capability when the channel lists none', async () => {
		const result = await checkIntegrationCapability({
			descriptor: descriptor(),
			capability: 'search_users',
			hostContext: accountRunContext,
		});

		expect(result).toBeUndefined();
		expect(connections.clear).not.toHaveBeenCalled();
	});

	it('allows a listed capability that holds its grant', async () => {
		connections.clear.mockResolvedValue(mock());

		const result = await checkIntegrationCapability({
			descriptor: descriptor(['send_dm']),
			capability: 'send_dm',
			hostContext: accountRunContext,
		});

		expect(result).toBeUndefined();
		expect(connections.clear).toHaveBeenCalledWith(
			'account-1',
			{
				resourceType: 'integration',
				resourceIds: ['slack:send_dm'],
				usageKey: 'integration:slack',
			},
			accountRunContext,
		);
	});

	it('refuses a listed capability that has no grant', async () => {
		connections.clear.mockRejectedValue(new UserError('no access'));

		const result = await checkIntegrationCapability({
			descriptor: descriptor(['send_dm']),
			capability: 'search_users',
			hostContext: accountRunContext,
		});

		expect(result).toEqual({
			ok: false,
			error: {
				code: 'PERMISSION_NOT_GRANTED',
				message: expect.stringContaining('search_users'),
			},
		});
	});

	it('allows every capability for a run that acts as no agent account', async () => {
		const result = await checkIntegrationCapability({
			descriptor: descriptor(['send_dm']),
			capability: 'search_users',
			hostContext: {},
		});

		expect(result).toBeUndefined();
		expect(connections.clear).not.toHaveBeenCalled();
	});
});
