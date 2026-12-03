import type { EndpointGroupLoader } from '../types';

export const mcpServersEndpoints: EndpointGroupLoader = async () => {
	// The manifest also registers the tool adapters that the module needs at init.
	const { packagedModules } = await import('@/modules/modules.manifest.js');
	await packagedModules['mcp-servers']?.();
};
