import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { useSettingsStore } from '@n8n/stores/settings.store';

import { mockedStore } from '@/__tests__/utils';
import { usePostHog } from '@/app/stores/posthog.store';

import { customMcpServersEnabled, customMcpServersFlagEnabled } from './customMcpServersEnabled';

describe('customMcpServersEnabled', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	it('requires both the PostHog flag variant test and the admin switch', () => {
		const posthog = mockedStore(usePostHog);
		const settingsStore = useSettingsStore();

		posthog.getVariant.mockReturnValue('test');
		settingsStore.moduleSettings = { 'mcp-servers': { enabled: true } };
		expect(customMcpServersFlagEnabled()).toBe(true);
		expect(customMcpServersEnabled()).toBe(true);

		settingsStore.moduleSettings = { 'mcp-servers': { enabled: false } };
		expect(customMcpServersFlagEnabled()).toBe(true);
		expect(customMcpServersEnabled()).toBe(false);

		posthog.getVariant.mockReturnValue('control');
		settingsStore.moduleSettings = { 'mcp-servers': { enabled: true } };
		expect(customMcpServersFlagEnabled()).toBe(false);
		expect(customMcpServersEnabled()).toBe(false);
	});
});
