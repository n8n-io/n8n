import { AGENTS_GOAL_BASED_RUNS_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';

import { AgentGoalBasedFlagGate } from '../agent-goal-based-flag-gate';

function setup(
	options: {
		planToolsEnabled?: boolean;
		backgroundTasksEnabled?: boolean;
		flagValue?: boolean | string | undefined;
	} = {},
) {
	const agentsConfig = mock<AgentsConfig>({
		planToolsEnabled: options.planToolsEnabled ?? false,
		backgroundTasksEnabled: options.backgroundTasksEnabled ?? false,
	});
	const postHogClient = mock<PostHogClient>();
	postHogClient.getFeatureFlagForInstance.mockResolvedValue(options.flagValue);

	const service = new AgentGoalBasedFlagGate(agentsConfig, postHogClient);

	return { service, agentsConfig, postHogClient };
}

describe('AgentGoalBasedFlagGate', () => {
	it('returns false for both flags when env vars and PostHog flag are off', async () => {
		const { service, postHogClient } = setup({ flagValue: false });

		expect(await service.isPlanToolsEnabled()).toBe(false);
		expect(await service.isBackgroundTasksEnabled()).toBe(false);
		expect(await service.resolveFlags()).toEqual({
			planToolsEnabled: false,
			backgroundTasksEnabled: false,
		});
		expect(postHogClient.getFeatureFlagForInstance).toHaveBeenCalledWith(
			AGENTS_GOAL_BASED_RUNS_FLAG,
		);
	});

	it('enables both plan tools and background tasks when the PostHog instance flag is true', async () => {
		const { service, postHogClient } = setup({ flagValue: true });

		expect(await service.isPlanToolsEnabled()).toBe(true);
		expect(await service.isBackgroundTasksEnabled()).toBe(true);
		expect(await service.resolveFlags()).toEqual({
			planToolsEnabled: true,
			backgroundTasksEnabled: true,
		});
		expect(postHogClient.getFeatureFlagForInstance).toHaveBeenCalledWith(
			AGENTS_GOAL_BASED_RUNS_FLAG,
		);
	});

	it('treats non-true PostHog values as disabled', async () => {
		const { service } = setup({ flagValue: 'control' });

		expect(await service.resolveFlags()).toEqual({
			planToolsEnabled: false,
			backgroundTasksEnabled: false,
		});
	});

	it('falls back to false when PostHog lookup rejects', async () => {
		const { service, postHogClient } = setup();
		postHogClient.getFeatureFlagForInstance.mockRejectedValue(new Error('PostHog unavailable'));

		expect(await service.resolveFlags()).toEqual({
			planToolsEnabled: false,
			backgroundTasksEnabled: false,
		});
	});

	it('allows individual env vars to act as one-way true overrides', async () => {
		const planOnly = setup({
			planToolsEnabled: true,
			backgroundTasksEnabled: false,
			flagValue: false,
		});
		expect(await planOnly.service.resolveFlags()).toEqual({
			planToolsEnabled: true,
			backgroundTasksEnabled: false,
		});

		const bgOnly = setup({
			planToolsEnabled: false,
			backgroundTasksEnabled: true,
			flagValue: false,
		});
		expect(await bgOnly.service.resolveFlags()).toEqual({
			planToolsEnabled: false,
			backgroundTasksEnabled: true,
		});
	});

	it('skips PostHog when both env overrides are already true', async () => {
		const { service, postHogClient } = setup({
			planToolsEnabled: true,
			backgroundTasksEnabled: true,
			flagValue: false,
		});

		expect(await service.resolveFlags()).toEqual({
			planToolsEnabled: true,
			backgroundTasksEnabled: true,
		});
		expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
	});

	it('keeps postHogFlagEnabled separate from env overrides in resolveTelemetryState', async () => {
		const envOverride = setup({ planToolsEnabled: true, flagValue: false });
		expect(await envOverride.service.resolveTelemetryState()).toEqual({
			goalBasedEnabled: true,
			postHogFlagEnabled: false,
		});

		const postHogOn = setup({ planToolsEnabled: false, flagValue: true });
		expect(await postHogOn.service.resolveTelemetryState()).toEqual({
			goalBasedEnabled: true,
			postHogFlagEnabled: true,
		});
	});
});
