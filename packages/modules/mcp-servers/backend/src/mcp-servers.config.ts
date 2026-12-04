import { Config, Env, nonnegativeIntSchema } from '@n8n/config';

@Config
export class McpServersConfig {
	/** Maximum tool calls that can run at the same time for each custom MCP server, in each main process. When a server reaches this limit, n8n answers new calls with an error that says the server is busy. Set to 0 to remove the limit. */
	@Env('N8N_MCP_SERVERS_MAX_CONCURRENT_RUNS', nonnegativeIntSchema)
	maxConcurrentRuns: number = 10;

	/** Maximum agent sessions that can run at the same time for each custom MCP server, in each main process. A session that waits for an approval does not count. Set to 0 to remove the limit. */
	@Env('N8N_MCP_SERVERS_MAX_CONCURRENT_AGENT_RUNS', nonnegativeIntSchema)
	maxConcurrentAgentRuns: number = 50;

	/** Maximum time in minutes that one agent turn started from a custom MCP server can run. n8n stops the turn after this time. */
	@Env('N8N_MCP_SERVERS_AGENT_MAX_RUN_MINUTES', nonnegativeIntSchema)
	agentMaxRunMinutes: number = 60;

	/** Maximum requests from one IP address to the endpoints of custom MCP servers, in each five-minute window. An AI client checks each running agent task about every 2 seconds, which is about 150 requests in five minutes for each task. Set to 0 to turn off this limit. */
	@Env('N8N_MCP_SERVERS_RATE_LIMIT', nonnegativeIntSchema)
	rateLimit: number = 1000;
}
