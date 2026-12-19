import { Catalog } from './catalog';
import { agentAnalytics } from './domains/agent-analytics';
import { agentActions } from './domains/agents';
import { analyticsActions } from './domains/analytics';
import { appActions } from './domains/apps';
import { collaborationActions } from './domains/collaboration';
import { contextActions } from './domains/context';
import { credentialActions } from './domains/credentials';
import { nodeDiscovery } from './domains/discovery';
import { knowledgeActions } from './domains/knowledge';
import { operationalActions } from './domains/operations';
import { workflowRuns } from './domains/runs';
import { serverActions } from './domains/servers';
import { tableActions } from './domains/tables';
import { workflowAuthoring } from './domains/workflow-authoring';
import type { McpProtectedResource } from './mcp-protected-resource';
import { publicActions } from './public-actions';

/** OAuth consent and tool dispatch must use the same operation definitions. */
export function createCatalog(resource: McpProtectedResource) {
	const operations = [
		...contextActions(),
		...collaborationActions(),
		...nodeDiscovery(),
		...credentialActions(),
		...tableActions(),
		...workflowAuthoring(),
		...workflowRuns(),
		...agentActions(),
		...appActions(),
		...knowledgeActions(),
		...serverActions(),
		...operationalActions(),
		...analyticsActions(),
		...agentAnalytics(),
		...publicActions(),
	];
	const catalog = new Catalog(operations);
	resource.registerOperations(operations);
	return catalog;
}
