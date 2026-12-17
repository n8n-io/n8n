import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import type { AiGatewayBrowserUseService } from '@/services/ai-gateway-browser-use.service';

import type { AgentExecutionLiveness } from '../../agent-execution-liveness';
import { SystemAgentRegistry } from '../../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../../system-agents/system-agent.types';
import { CloudBrowserAvailabilityService } from '../cloud-browser-availability.service';

describe('CloudBrowserAvailabilityService', async () => {
	function setup({ gatewayEnabled = true, singleProcess = true } = {}) {
		gateway.isGatewayBrowserUseEnabled.mockReturnValue(gatewayEnabled);
		const liveness = mock<AgentExecutionLiveness>();
		liveness.isSingleProcess.mockReturnValue(singleProcess);
		const systemAgents = new SystemAgentRegistry();
		systemAgents.register(
			mock<SystemAgentProvider>({
				agentId: 'system-agent',
				// A provider can ask a remote service, so the hook can answer later.
				isCloudBrowserEnabled: async (agentId) => agentId === 'browser-agent',
			}),
		);
		systemAgents.register(
			mock<SystemAgentProvider>({
				agentId: 'plain-system-agent',
				isCloudBrowserEnabled: undefined,
			}),
		);
		systemAgents.register(
			mock<SystemAgentProvider>({
				agentId: 'failing-system-agent',
				isCloudBrowserEnabled: async () => {
					throw new Error('settings are not readable');
				},
			}),
		);
		return new CloudBrowserAvailabilityService(gateway, liveness, systemAgents, logger);
	}

	const gateway = mock<AiGatewayBrowserUseService>();
	const logger = mock<Logger>();

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each([
		{ gatewayEnabled: true, singleProcess: true, supported: true },
		{ gatewayEnabled: false, singleProcess: true, supported: false },
		{ gatewayEnabled: true, singleProcess: false, supported: false },
	])(
		'is supported on the instance: $supported (gateway browser $gatewayEnabled, single process $singleProcess)',
		({ supported, ...instance }) => {
			expect(setup(instance).isSupportedOnInstance()).toBe(supported);
		},
	);

	it('is not supported on the instance, and logs the error, when the gateway check fails', () => {
		const service = setup();
		gateway.isGatewayBrowserUseEnabled.mockImplementation(() => {
			throw new Error('license provider has not been set');
		});

		expect(service.isSupportedOnInstance()).toBe(false);
		expect(logger.warn).toHaveBeenCalledWith(
			'Could not check if this instance can run a cloud browser',
			{ error: 'license provider has not been set' },
		);
	});

	it('is not available, and logs the error, when the hook of the system agent fails', async () => {
		await expect(
			setup().isAvailableForAgent({
				rootAgentId: 'failing-system-agent',
				agentId: 'browser-agent',
			}),
		).resolves.toBe(false);
		expect(logger.warn).toHaveBeenCalledWith(
			'Could not check if the cloud browser is on for an agent',
			expect.objectContaining({ rootAgentId: 'failing-system-agent', agentId: 'browser-agent' }),
		);
	});

	it('is available for an agent that its system agent turned the browser on for, on one process with the gateway browser on', async () => {
		await expect(
			setup().isAvailableForAgent({ rootAgentId: 'system-agent', agentId: 'browser-agent' }),
		).resolves.toBe(true);
	});

	it('is not available for an agent that its system agent did not turn the browser on for', async () => {
		await expect(
			setup().isAvailableForAgent({ rootAgentId: 'system-agent', agentId: 'other-agent' }),
		).resolves.toBe(false);
	});

	it('is not available for a system agent that has no cloud browser hook', async () => {
		await expect(
			setup().isAvailableForAgent({ rootAgentId: 'plain-system-agent', agentId: 'browser-agent' }),
		).resolves.toBe(false);
	});

	it('does not check the gateway for a system agent that has no cloud browser hook', async () => {
		await setup().isAvailableForAgent({
			rootAgentId: 'plain-system-agent',
			agentId: 'browser-agent',
		});

		expect(gateway.isGatewayBrowserUseEnabled).not.toHaveBeenCalled();
	});

	it('is not available for a run of a project agent', async () => {
		await expect(
			setup().isAvailableForAgent({ rootAgentId: 'project-agent', agentId: 'browser-agent' }),
		).resolves.toBe(false);
	});

	it('is not available when the gateway browser is off', async () => {
		const service = setup({ gatewayEnabled: false });

		await expect(
			service.isAvailableForAgent({ rootAgentId: 'system-agent', agentId: 'browser-agent' }),
		).resolves.toBe(false);
	});

	it('is not available when more than one process runs agent executions', async () => {
		const service = setup({ singleProcess: false });

		await expect(
			service.isAvailableForAgent({ rootAgentId: 'system-agent', agentId: 'browser-agent' }),
		).resolves.toBe(false);
	});
});
