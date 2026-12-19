import { Catalog } from './catalog';
import { agentAnalytics } from './domains/agent-analytics';
import { agentActions } from './domains/agents';
import { analyticsActions } from './domains/analytics';
import { contextActions } from './domains/context';
import { nodeDiscovery } from './domains/discovery';
import { workflowRuns } from './domains/runs';
import { workflowAuthoring } from './domains/workflow-authoring';
import type { McpProtectedResource } from './mcp-protected-resource';
import { publicActions } from './public-actions';

/** OAuth consent and tool dispatch must use the same operation definitions. */
export function createCatalog(resource: McpProtectedResource) {
	const operations = [
		...contextActions(),
		...nodeDiscovery(),
		...workflowAuthoring(),
		...workflowRuns(),
		...agentActions(),
		...analyticsActions(),
		...agentAnalytics(),
		...publicActions(),
	];
	const catalog = new Catalog(operations);
	resource.registerOperations(operations);
	return catalog;
}
