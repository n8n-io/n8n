import { mock } from 'vitest-mock-extended';

import type { AgentToolPort } from '../../ports/agent-tool.port';
import type { ConnectorToolPort } from '../../ports/connector-tool.port';
import type { McpServerAdapters } from '../../ports/mcp-server-adapters';
import type { NodeToolPort } from '../../ports/node-tool.port';
import type { OAuthClientNamePort } from '../../ports/oauth-client-name.port';
import type { OAuthClientUsagePort } from '../../ports/oauth-client-usage.port';
import type { OAuthFlowStepsPort } from '../../ports/oauth-flow-steps.port';
import type { RefreshTokenPort } from '../../ports/refresh-token.port';
import type { SkillPort } from '../../ports/skill.port';
import type { TextDraftPort } from '../../ports/text-draft.port';
import type { WorkflowToolPort } from '../../ports/workflow-tool.port';

/** One mock for each port, in the shape that `McpServerAdapters.resolve()` returns. */
export function mockMcpServerPorts() {
	return {
		workflows: mock<WorkflowToolPort>(),
		agents: mock<AgentToolPort>(),
		nodes: mock<NodeToolPort>(),
		connectors: mock<ConnectorToolPort>(),
		textDrafts: mock<TextDraftPort>(),
		clients: mock<OAuthClientNamePort>(),
		clientUsage: mock<OAuthClientUsagePort>(),
		refreshTokens: mock<RefreshTokenPort>(),
		skills: mock<SkillPort>(),
		oauthFlowSteps: mock<OAuthFlowStepsPort>(),
	} satisfies ReturnType<McpServerAdapters['resolve']>;
}
