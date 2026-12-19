import { Config, Env } from '@n8n/config';

@Config
export class McpConfig {
	/**
	 * Set this to the public base URL if you serve MCP on a separate host, for example
	 * `https://mcp.example.com`. Don't include `/mcp-server/http`. When unset, n8n uses
	 * the instance URL.
	 */
	@Env('N8N_MCP_BASE_URL')
	baseUrl: string = '';
}
