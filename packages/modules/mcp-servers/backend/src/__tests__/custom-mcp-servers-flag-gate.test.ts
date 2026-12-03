import { CUSTOM_MCP_SERVERS_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { CustomMcpServersFlagGate } from '../services/custom-mcp-servers-flag-gate';
import type { McpServersSettingsService } from '../services/mcp-servers-settings.service';

describe('CustomMcpServersFlagGate', () => {
	const postHog = mock<PostHogClient>();
	const settings = mock<McpServersSettingsService>();
	const gate = new CustomMcpServersFlagGate(postHog, settings);

	beforeEach(() => {
		vi.clearAllMocks();
		settings.isEnabled.mockReturnValue(true);
	});

	it.each([
		['test', true],
		['control', false],
		[true, false],
		[undefined, false],
	])('reads the variant %j as enabled %j when the admin switch is on', async (variant, enabled) => {
		postHog.getFeatureFlagForInstance.mockResolvedValue(variant);

		expect(await gate.isEnabled()).toBe(enabled);
		expect(await gate.isFlagEnabled()).toBe(enabled);
		expect(postHog.getFeatureFlagForInstance).toHaveBeenCalledWith(CUSTOM_MCP_SERVERS_FLAG);
	});

	it('reads the flag for the instance, not for a user', async () => {
		postHog.getFeatureFlagForInstance.mockResolvedValue('test');

		await gate.isEnabled();

		expect(postHog.getFeatureFlags).not.toHaveBeenCalled();
	});

	it('reports disabled without reading PostHog when the admin switch is off', async () => {
		settings.isEnabled.mockReturnValue(false);
		postHog.getFeatureFlagForInstance.mockResolvedValue('test');

		expect(await gate.isEnabled()).toBe(false);
		expect(postHog.getFeatureFlagForInstance).not.toHaveBeenCalled();
		await expect(gate.assertEnabled()).rejects.toBeInstanceOf(NotFoundError);
	});

	it('keeps assertFlagEnabled passing while only the admin switch is off', async () => {
		settings.isEnabled.mockReturnValue(false);
		postHog.getFeatureFlagForInstance.mockResolvedValue('test');

		expect(await gate.isFlagEnabled()).toBe(true);
		await expect(gate.assertFlagEnabled()).resolves.toBeUndefined();
	});

	it('gives a 404 error when the flag is off, so that the feature looks unknown', async () => {
		postHog.getFeatureFlagForInstance.mockResolvedValue('control');

		await expect(gate.assertEnabled()).rejects.toBeInstanceOf(NotFoundError);
		await expect(gate.assertFlagEnabled()).rejects.toBeInstanceOf(NotFoundError);
	});

	it('passes when the flag gives the variant test and the admin switch is on', async () => {
		postHog.getFeatureFlagForInstance.mockResolvedValue('test');

		await expect(gate.assertEnabled()).resolves.toBeUndefined();
	});
});
