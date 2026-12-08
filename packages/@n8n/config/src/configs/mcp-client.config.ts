import { Time } from '@n8n/constants';

import { Config, Env } from '../decorators';

/** Configuration for the MCP Client Tool node. */
@Config
export class McpClientConfig {
	/**
	 * Time in milliseconds that the MCP Client Tool keeps an unused MCP connection
	 * open and an MCP server's tool list cached. During one workflow execution,
	 * this lets tool calls share one MCP session and lets an AI Agent skip
	 * fetching the tool list again before each model call. Increase it if
	 * stateful MCP servers lose their session during long agent runs.
	 */
	@Env('N8N_MCP_CLIENT_CACHE_TTL_MS')
	cacheTtl: number = 5 * Time.minutes.toMilliseconds;

	/**
	 * Maximum number of MCP connections that n8n keeps open across all running
	 * executions. The same limit applies to cached MCP tool lists. When the limit
	 * is reached, n8n closes or removes the oldest entry.
	 */
	@Env('N8N_MCP_CLIENT_CACHE_MAX_SIZE')
	cacheMaxSize: number = 500;
}
