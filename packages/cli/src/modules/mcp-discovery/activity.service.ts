// Experiment cleanup (123_surface_mcp_to_claude_trial_users, 175_surface_mcp_to_trial_users_v2)
import { getMcpClientBrand } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import type { McpCallerAuth } from '@n8n/backend-services/auth';
import { GlobalConfig } from '@n8n/config';
import { SettingsRepository } from '@n8n/db';
import { Service } from '@n8n/di';

export const isClaudeMcpClient = (name: string | undefined): boolean =>
	Boolean(
		name && (getMcpClientBrand(name) === 'claude' || name.toLowerCase() === 'anthropic/toolbox'),
	);

export const discoveryUserKey = (userId: string, field: string) =>
	`experiment.mcpDiscovery.${userId}.${field}`;

// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
export const connectionKeyV2 = (userId: string, type: 'oauth' | 'api_key', id: string) =>
	discoveryUserKey(userId, `v2.${type}.${id}`);

export async function readActivityV2(settings: SettingsRepository, userId: string) {
	const key = discoveryUserKey(userId, 'v2.eligibleAt');
	// The original completion key records workflow writes from every MCP client.
	const usedKey = discoveryUserKey(userId, 'claudeMcpUsedAt');
	const rows = await settings.findByKeys([key, usedKey]);
	const eligibleAt = Number(rows.find((row) => row.key === key)?.value);
	const usedAt = Number(rows.find((row) => row.key === usedKey)?.value);
	return {
		key,
		eligibleAt: Number.isFinite(eligibleAt) && eligibleAt > 0 ? eligibleAt : undefined,
		hasUsedMcp: Number.isFinite(usedAt) && usedAt > 0,
	};
}
// EOF Experiment cleanup

const connectionField = (caller?: McpCallerAuth): string | undefined =>
	caller?.authType === 'oauth'
		? `claudeClient.${caller.clientId}`
		: caller?.apiKeyId
			? `claudeApiKey.${caller.apiKeyId}`
			: undefined;

@Service()
export class McpDiscoveryActivityService {
	constructor(
		private readonly settings: SettingsRepository,
		private readonly config: GlobalConfig,
		private readonly logger: Logger,
	) {}

	async recordClaudeConnection(
		userId: string,
		clientName?: string,
		caller?: McpCallerAuth,
	): Promise<void> {
		if (this.config.deployment.type !== 'cloud' || !isClaudeMcpClient(clientName)) return;
		const field = connectionField(caller);
		if (!field) return;
		await this.settings.claimKey(discoveryUserKey(userId, field), String(Date.now()));
	}

	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	async recordConnectionV2(userId: string, caller: McpCallerAuth, canUsePrompt: boolean) {
		const id = caller.authType === 'oauth' ? caller.clientId : caller.apiKeyId;
		if (!id || this.config.deployment.type !== 'cloud') return;
		const connectedAt = Date.now();
		const { eligibleAt, hasUsedMcp } = await readActivityV2(this.settings, userId);
		if (eligibleAt === undefined || hasUsedMcp) return;
		// A renewed grant can change the tools available to the same client.
		await this.settings.upsertByKey(
			connectionKeyV2(userId, caller.authType, id),
			JSON.stringify({ connectedAt, canUsePrompt }),
			false,
			{},
		);
	}
	// EOF Experiment cleanup

	async recordFirstLogin(userId: string, loggedInAt: number): Promise<void> {
		if (this.config.deployment.type !== 'cloud') return;
		await this.settings.claimKey(discoveryUserKey(userId, 'firstLoginAt'), String(loggedInAt));
	}

	async recordMcpToolResult(
		userId: string,
		toolName: string,
		status: 'success' | 'error',
		workflowId?: string,
		appliedOperations?: number,
	): Promise<void> {
		if (this.config.deployment.type !== 'cloud' || status !== 'success') return;
		if (!workflowId || !['create_workflow_from_code', 'update_workflow'].includes(toolName)) return;
		if (toolName === 'update_workflow' && appliedOperations === 0) return;
		// Keep the existing key so previous completions still hide entry points.
		await this.settings.claimKey(discoveryUserKey(userId, 'claudeMcpUsedAt'), String(Date.now()));
	}

	async recordAssistantMutation(userId: string, changedAt = Date.now()): Promise<void> {
		if (this.config.deployment.type !== 'cloud') return;
		try {
			await this.settings.claimKey(
				discoveryUserKey(userId, 'assistantMutationAt'),
				String(changedAt),
			);
		} catch (error) {
			this.logger.warn('Failed to record MCP discovery Assistant activity', { error });
		}
	}
}
// EOF Experiment cleanup
