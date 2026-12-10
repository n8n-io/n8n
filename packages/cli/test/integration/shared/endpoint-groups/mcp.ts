import type { EndpointGroupLoader } from '../types';

export const mcpEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/mcp/mcp.module.js');
};
