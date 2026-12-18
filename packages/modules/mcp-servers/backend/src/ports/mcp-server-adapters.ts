import type { AgentToolPort } from './agent-tool.port';
import type { CollectionPort } from './collection.port';
import type { McpServerFilePort } from './file.port';
import type { NodeToolPort } from './node-tool.port';
import type { OAuthClientNamePort } from './oauth-client-name.port';
import type { OAuthClientUsagePort } from './oauth-client-usage.port';
import type { OAuthFlowStepsPort } from './oauth-flow-steps.port';
import type { RefreshTokenPort } from './refresh-token.port';
import type { SkillPort } from './skill.port';
import type { TextDraftPort } from './text-draft.port';
import type { WorkflowToolPort } from './workflow-tool.port';

/**
 * The CLI registers this resolver when it loads the module. The module calls it
 * in `init()`, because the adapters need the database connection, which does not
 * exist yet at load time.
 */
export abstract class McpServerAdapters {
	abstract resolve(): {
		workflows: WorkflowToolPort;
		agents: AgentToolPort;
		nodes: NodeToolPort;
		textDrafts: TextDraftPort;
		clients: OAuthClientNamePort;
		clientUsage: OAuthClientUsagePort;
		refreshTokens: RefreshTokenPort;
		skills: SkillPort;
		collections: CollectionPort;
		oauthFlowSteps: OAuthFlowStepsPort;
		files: McpServerFilePort;
	};
}
