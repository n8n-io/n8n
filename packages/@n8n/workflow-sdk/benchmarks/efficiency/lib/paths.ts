import * as path from 'node:path';

export const SDK_ROOT = path.resolve(__dirname, '..', '..', '..');
export const REPO_ROOT = path.resolve(SDK_ROOT, '..', '..', '..');

export const TEMPLATES_ZIP = path.join(
	SDK_ROOT,
	'test-fixtures/real-workflows/public_published_templates.zip',
);

export const NODE_DEFINITION_DIRS = [
	path.join(REPO_ROOT, 'packages/nodes-base/dist/node-definitions'),
	path.join(REPO_ROOT, 'packages/@n8n/nodes-langchain/dist/node-definitions'),
];

export const NODES_JSON = [
	path.join(REPO_ROOT, 'packages/nodes-base/dist/types/nodes.json'),
	path.join(REPO_ROOT, 'packages/@n8n/nodes-langchain/dist/types/nodes.json'),
];

export const AI_UTILITIES_NODE_CATALOG = path.join(
	REPO_ROOT,
	'packages/@n8n/ai-utilities/src/node-catalog/index.ts',
);

export const MCP_BUILDER_DIR = path.join(
	REPO_ROOT,
	'packages/cli/src/modules/mcp/tools/workflow-builder',
);

export const INSTANCE_AI_DIR = path.join(REPO_ROOT, 'packages/@n8n/instance-ai');

export const RESULTS_DIR = path.resolve(__dirname, '..', 'results');
