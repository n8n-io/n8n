// Experiment cleanup (176_custom_mcp_server_naming)
import type { CustomMcpServerNamingVariant } from '@n8n/frontend-module-sdk';
import {
	getMcpServerNamingKey,
	type McpServerNamingSurface,
} from '@n8n/frontend-module-mcp-servers';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { CUSTOM_MCP_SERVER_NAMING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

const VALID_VARIANTS = new Set<string>([
	CUSTOM_MCP_SERVER_NAMING_EXPERIMENT.control,
	CUSTOM_MCP_SERVER_NAMING_EXPERIMENT.mcpToolkit,
	CUSTOM_MCP_SERVER_NAMING_EXPERIMENT.mcp,
]);

function isCustomMcpServerNamingVariant(value: unknown): value is CustomMcpServerNamingVariant {
	return typeof value === 'string' && VALID_VARIANTS.has(value);
}

/**
 * Active variant of the `176_custom_mcp_server_naming` experiment.
 * Defaults safely to `'control'` when the flag is disabled, unset, boolean, or unknown.
 * Reads reactive state.
 */
export const customMcpServerNamingVariant = (): CustomMcpServerNamingVariant => {
	const variant = usePostHog().getVariant(CUSTOM_MCP_SERVER_NAMING_EXPERIMENT.name);
	return isCustomMcpServerNamingVariant(variant)
		? variant
		: CUSTOM_MCP_SERVER_NAMING_EXPERIMENT.control;
};

export function useCustomMcpServerNaming() {
	const i18n = useI18n();
	const currentVariant = computed(() => customMcpServerNamingVariant());

	const text = (surface: McpServerNamingSurface) =>
		i18n.baseText(getMcpServerNamingKey(currentVariant.value, surface));

	return {
		currentVariant,
		text,
	};
}
// EOF Experiment cleanup
