import type { McpServerToolResponse } from '@n8n/api-types';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { computed, watch } from 'vue';

import { titleFromUrl } from '../utils/connector-config';

/**
 * How the Build tab shows a connector: the registry node for its icon, and a title. The title is
 * the one that the builder gave, or else the app: "Notion" for the registry node "Notion MCP", or
 * the host of the URL. A connector without any of these shows its name.
 */
export function useConnectorAppearance(tool: () => McpServerToolResponse | null) {
	const nodeTypeName = computed(() => tool()?.connector?.metadata?.nodeTypeName);
	const nodeType = computed(() => {
		const name = nodeTypeName.value;
		if (!name) return null;
		const types = capabilityRegistry.tryUse(capabilities.typeDescriptions);
		return types?.nodeTypes().find((type) => type.name === name) ?? null;
	});
	const title = computed(() => {
		const current = tool();
		const connector = current?.connector;
		const given = connector?.metadata?.title;
		if (given) return given;
		const registryTitle = nodeType.value?.displayName.replace(/\s+MCP$/, '');
		if (registryTitle) return registryTitle;
		const fromUrl = connector ? titleFromUrl(connector.url) : '';
		return fromUrl || current?.toolName || '';
	});

	// The shell loads the node types on first use. Only the icon and the title of a registry
	// connector need them.
	watch(
		nodeTypeName,
		(name) => {
			if (!name) return;
			void capabilityRegistry
				.tryUse(capabilities.typeDescriptions)
				?.load()
				.catch(() => undefined);
		},
		{ immediate: true },
	);

	return { nodeType, title };
}
