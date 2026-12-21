// Experiment cleanup (176_custom_mcp_server_naming)
import {
	capabilities,
	capabilityRegistry,
	type CustomMcpServerNamingVariant,
} from '@n8n/frontend-module-sdk';
import { type BaseTextKey, i18n, useI18n } from '@n8n/i18n';
import { computed } from 'vue';

export type McpServerNamingSurface =
	| 'tab'
	| 'menuCreate'
	| 'createButton'
	| 'createTitle'
	| 'renameTitle'
	| 'emptyHeading'
	| 'emptyDescription'
	| 'listSearch'
	| 'listNoResults'
	| 'switcherNew'
	| 'switcherEmpty'
	| 'settingsTitle'
	| 'settingsEnableLabel';

/**
 * Variant-to-i18n-key mapping for the `176_custom_mcp_server_naming` experiment.
 * Edit copy in `packages/frontend/@n8n/i18n/src/locales/en.json` or add variants here.
 */
export const MCP_SERVER_NAMING_KEYS: Record<
	CustomMcpServerNamingVariant,
	Record<McpServerNamingSurface, BaseTextKey>
> = {
	control: {
		tab: 'mcpServers.tab',
		menuCreate: 'projects.menu.create.mcpServer',
		createButton: 'mcpServers.create.button',
		createTitle: 'mcpServers.create.title',
		renameTitle: 'mcpServers.rename.title',
		emptyHeading: 'mcpServers.empty.heading',
		emptyDescription: 'mcpServers.empty.description',
		listSearch: 'mcpServers.list.search',
		listNoResults: 'mcpServers.list.noResults',
		switcherNew: 'mcpServers.server.header.switcher.newServer',
		switcherEmpty: 'mcpServers.server.header.switcher.empty',
		settingsTitle: 'settings.mcpServers',
		settingsEnableLabel: 'settings.mcpServers.enable.label',
	},
	mcp_toolkit: {
		tab: 'mcpServers.naming.mcpToolkit.tab',
		menuCreate: 'mcpServers.naming.mcpToolkit.menuCreate',
		createButton: 'mcpServers.naming.mcpToolkit.createButton',
		createTitle: 'mcpServers.naming.mcpToolkit.createTitle',
		renameTitle: 'mcpServers.naming.mcpToolkit.renameTitle',
		emptyHeading: 'mcpServers.naming.mcpToolkit.emptyHeading',
		emptyDescription: 'mcpServers.naming.mcpToolkit.emptyDescription',
		listSearch: 'mcpServers.naming.mcpToolkit.listSearch',
		listNoResults: 'mcpServers.naming.mcpToolkit.listNoResults',
		switcherNew: 'mcpServers.naming.mcpToolkit.switcherNew',
		switcherEmpty: 'mcpServers.naming.mcpToolkit.switcherEmpty',
		settingsTitle: 'mcpServers.naming.mcpToolkit.settingsTitle',
		settingsEnableLabel: 'mcpServers.naming.mcpToolkit.settingsEnableLabel',
	},
	mcp: {
		tab: 'mcpServers.naming.mcp.tab',
		menuCreate: 'mcpServers.naming.mcp.menuCreate',
		createButton: 'mcpServers.naming.mcp.createButton',
		createTitle: 'mcpServers.naming.mcp.createTitle',
		renameTitle: 'mcpServers.naming.mcp.renameTitle',
		emptyHeading: 'mcpServers.naming.mcp.emptyHeading',
		emptyDescription: 'mcpServers.naming.mcp.emptyDescription',
		listSearch: 'mcpServers.naming.mcp.listSearch',
		listNoResults: 'mcpServers.naming.mcp.listNoResults',
		switcherNew: 'mcpServers.naming.mcp.switcherNew',
		switcherEmpty: 'mcpServers.naming.mcp.switcherEmpty',
		settingsTitle: 'mcpServers.naming.mcp.settingsTitle',
		settingsEnableLabel: 'mcpServers.naming.mcp.settingsEnableLabel',
	},
};

export function getMcpServerNamingKey(
	variant: CustomMcpServerNamingVariant,
	surface: McpServerNamingSurface,
): BaseTextKey {
	return (MCP_SERVER_NAMING_KEYS[variant] ?? MCP_SERVER_NAMING_KEYS.control)[surface];
}

/** Active naming variant from the shell capability. Defaults safely to `'control'`. */
export function getCustomMcpServerNamingVariant(): CustomMcpServerNamingVariant {
	const variant = capabilityRegistry.tryUse(capabilities.customMcpServerNamingVariant)?.();
	if (variant && Object.hasOwn(MCP_SERVER_NAMING_KEYS, variant)) {
		return variant;
	}
	return 'control';
}

/** Reads reactive state, so call inside a getter, `computed`, or template. */
export function getMcpServerNamingText(surface: McpServerNamingSurface): string {
	return i18n.baseText(getMcpServerNamingKey(getCustomMcpServerNamingVariant(), surface));
}

export function useMcpServerNaming() {
	const locale = useI18n();
	const currentVariant = computed(() => getCustomMcpServerNamingVariant());
	const text = (surface: McpServerNamingSurface) =>
		locale.baseText(getMcpServerNamingKey(currentVariant.value, surface));

	return {
		currentVariant,
		text,
	};
}
// EOF Experiment cleanup
