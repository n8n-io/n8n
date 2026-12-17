import { CUSTOM_MCP_SERVERS_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import { NotFoundError } from '@n8n/errors';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import type { McpServersSettingsService } from '../services/mcp-servers-settings.service';

describe('CustomMcpServersGate', () => {
	const postHog = mock<PostHogClient>();
	const settings = mock<McpServersSettingsService>();
	const gate = new CustomMcpServersGate(
		postHog,
		settings,
		mock<InstanceSettings>({ instanceType: 'main' }),
	);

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

	it('checks the current admin switch and rollout flag on a worker', async () => {
		const worker = new CustomMcpServersGate(
			postHog,
			settings,
			mock<InstanceSettings>({ instanceType: 'worker' }),
		);
		let enabled = true;
		settings.load.mockImplementation(async () => {
			settings.isEnabled.mockReturnValue(enabled);
		});
		postHog.getFeatureFlagForInstance.mockResolvedValueOnce('control').mockResolvedValue('test');

		expect(await worker.isEnabled()).toBe(false);
		expect(await worker.isEnabled()).toBe(true);
		enabled = false;
		expect(await worker.isEnabled()).toBe(false);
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
