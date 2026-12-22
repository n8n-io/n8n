import {
	DELEGATE_SUB_AGENT_TOOL_NAME,
	FLAG_MEMORY_TOOL_NAME,
	READ_HISTORY_TOOL_NAME,
	RECALL_MEMORY_TOOL_NAME,
	SKILL_LOAD_TOOL_NAME,
	WORKSPACE_TOOL_NAMES,
	WRITE_TODOS_TOOL_NAME,
} from '@n8n/agents';
import {
	findAgentToolNameCollisions,
	getVectorStoreToolName,
	N8N_CHAT_ACTION_TOOL_NAME,
	N8N_CHAT_CONTEXT_TOOL_NAME,
	RESERVED_TOOL_CATALOG_NAMES,
} from '@n8n/api-types';
import type { AgentJsonConfig, ReservedToolNameCollision } from '@n8n/api-types';

import { BACKGROUND_JOBS_TOOL_NAME } from '../background/background-job-messages';
import {
	CLOUD_BROWSER_REQUEST_USER_ACTION_TOOL_NAME,
	CLOUD_BROWSER_START_SESSION_TOOL_NAME,
	CLOUD_BROWSER_TOOLKIT_TOOL_NAMES,
} from '../cloud-browser/cloud-browser.constants';
import { isIntegrationToolName } from '../integrations/integration-tool-names';
import { CONVERSATION_TOOL_NAMES } from '../integrations/integration-tool-types';
import { AGENT_PLAN_TOOL_NAMES } from '../plans/agent-plan.schema';
import {
	FETCH_INPUT_DATA_TOOL_NAME,
	FETCH_WORKFLOW_CONTEXT_TOOL_NAME,
	GET_ENVIRONMENT_TOOL_NAME,
	IMPORT_FILES_TOOL_NAME,
	KNOWLEDGE_TOOL_NAMES,
	MARK_SESSION_FAILED_TOOL_NAME,
	READ_BINARY_DATA_TOOL_NAME,
	SEND_FEEDBACK_TOOL_NAME,
	WAKEUP_TIMERS_TOOL_NAME,
	WEB_SEARCH_TOOL_NAME,
} from './built-in-tool-names';

export interface VectorStoreToolNameCollision {
	index: number;
	storeName: string;
	toolName: string;
}

// Fixed names of built-in tools the runtime attaches, some only on a condition. A user tool or vector
// store tool with one of these names makes `Agent.build()` fail once the built-in tool attaches.
// `isReservedToolName` also checks the generated integration tool names.
const STATIC_RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
	...RESERVED_TOOL_CATALOG_NAMES,
	N8N_CHAT_CONTEXT_TOOL_NAME,
	N8N_CHAT_ACTION_TOOL_NAME,
	DELEGATE_SUB_AGENT_TOOL_NAME,
	WRITE_TODOS_TOOL_NAME,
	READ_HISTORY_TOOL_NAME,
	RECALL_MEMORY_TOOL_NAME,
	FLAG_MEMORY_TOOL_NAME,
	SKILL_LOAD_TOOL_NAME,
	...WORKSPACE_TOOL_NAMES,
	GET_ENVIRONMENT_TOOL_NAME,
	READ_BINARY_DATA_TOOL_NAME,
	IMPORT_FILES_TOOL_NAME,
	MARK_SESSION_FAILED_TOOL_NAME,
	SEND_FEEDBACK_TOOL_NAME,
	FETCH_INPUT_DATA_TOOL_NAME,
	FETCH_WORKFLOW_CONTEXT_TOOL_NAME,
	WEB_SEARCH_TOOL_NAME,
	...KNOWLEDGE_TOOL_NAMES,
	BACKGROUND_JOBS_TOOL_NAME,
	WAKEUP_TIMERS_TOOL_NAME,
	...Object.values(AGENT_PLAN_TOOL_NAMES),
	CLOUD_BROWSER_START_SESSION_TOOL_NAME,
	CLOUD_BROWSER_REQUEST_USER_ACTION_TOOL_NAME,
	...CLOUD_BROWSER_TOOLKIT_TOOL_NAMES,
	...CONVERSATION_TOOL_NAMES,
]);

export function isReservedToolName(name: string): boolean {
	return STATIC_RESERVED_TOOL_NAMES.has(name) || isIntegrationToolName(name);
}

export function findReservedToolNameCollisions(
	config: Pick<AgentJsonConfig, 'tools'>,
): ReservedToolNameCollision[] {
	return findAgentToolNameCollisions(config, isReservedToolName);
}

export function findReservedVectorStoreToolNameCollisions(
	config: Pick<AgentJsonConfig, 'vectorStores'>,
): VectorStoreToolNameCollision[] {
	const collisions: VectorStoreToolNameCollision[] = [];
	(config.vectorStores ?? []).forEach((store, index) => {
		const toolName = getVectorStoreToolName(store.name);
		if (isReservedToolName(toolName)) collisions.push({ index, storeName: store.name, toolName });
	});
	return collisions;
}
