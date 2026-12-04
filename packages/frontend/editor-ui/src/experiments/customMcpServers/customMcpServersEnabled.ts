import { CUSTOM_MCP_SERVERS_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useSettingsStore } from '@n8n/stores/settings.store';

/** Whether the PostHog flag gives this instance the variant `test`. Reads reactive state. */
export const customMcpServersFlagEnabled = () =>
	usePostHog().getVariant(CUSTOM_MCP_SERVERS_EXPERIMENT.name) ===
	CUSTOM_MCP_SERVERS_EXPERIMENT.test;

/**
 * Whether custom MCP servers are enabled on this instance: the PostHog flag is `test`
 * and the admin switch is not turned off. Reads reactive state.
 */
export const customMcpServersEnabled = () =>
	customMcpServersFlagEnabled() &&
	useSettingsStore().moduleSettings['mcp-servers']?.enabled !== false;
