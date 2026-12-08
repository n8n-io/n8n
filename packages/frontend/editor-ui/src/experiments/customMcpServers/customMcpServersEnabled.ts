import { CUSTOM_MCP_SERVERS_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useSettingsStore } from '@n8n/stores/settings.store';

/** Whether the PostHog flag gives this instance the variant `test`. Reads reactive state. */
export const customMcpServersFlagEnabled = () =>
	usePostHog().getVariant(CUSTOM_MCP_SERVERS_EXPERIMENT.name) ===
	CUSTOM_MCP_SERVERS_EXPERIMENT.test;

/**
 * Whether custom MCP servers are enabled on this instance: the `mcp-servers` module is active,
 * the PostHog flag is `test` and the admin switch is not turned off. An inactive module sends no
 * settings, so the switch check alone reads it as on. Reads reactive state.
 */
export const customMcpServersEnabled = () => {
	const settingsStore = useSettingsStore();
	return (
		settingsStore.isModuleActive('mcp-servers') &&
		customMcpServersFlagEnabled() &&
		settingsStore.moduleSettings['mcp-servers']?.enabled !== false
	);
};
