// The module's public entry for consumers. The shell imports the descriptor from
// `./mcp-servers.module` instead. Export
// here anything else the shell (or a test) needs: deep paths into `src/` are not
// part of the contract.
export { McpServersModule } from './mcp-servers.module';
export {
	MCP_SERVER_CONNECTIONS_VIEW,
	MCP_SERVER_VIEW,
	MCP_SERVERS_LIST_VIEW,
	PROJECT_MCP_SERVERS,
} from './mcp-servers.constants';
export { useOpenCreateMcpServerDialog } from './composables/useCreateMcpServerDialog';
export { listMcpServers } from './mcp-servers.api';

// Lazy, so the shell's eager import of this entry keeps the view out of the boot chunk.
export const loadMcpServerView = async () => (await import('./views/McpServerView.vue')).default;
/** The welcome state of a new Assistant thread on a server: an intro and one suggestion. */
export const loadMcpServerAssistantIntro = async () =>
	(await import('./components/McpServerAssistantIntro.vue')).default;
/** The warning before an archive or a delete: the custom MCP servers that use the resource. */
export const loadMcpServerUsageNotice = async () =>
	(await import('./components/McpServerUsageNotice.vue')).default;
