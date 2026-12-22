// Experiment cleanup (123_surface_mcp_to_claude_trial_users, 175_surface_mcp_to_trial_users_v2)
import { GlobalConfig } from '@n8n/config';
import { ApiKeyRepository, SettingsRepository } from '@n8n/db';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
import { InstanceWriteAccessService } from '@n8n/backend-services';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { INSTANCE_MCP_RESOURCE_ID } from '@n8n/constants';
import { jsonParse } from 'n8n-workflow';
import { z } from 'zod';
// EOF Experiment cleanup

import { UserConsentRepository } from '@/modules/oauth-server/database/repositories/oauth-user-consent.repository';

import {
	connectionKeyV2,
	discoveryUserKey,
	isClaudeMcpClient,
	readActivityV2,
} from './activity.service';
import { McpDiscoveryActivityEvents } from './activity-events.service';
import { evaluateMcpDiscoveryEligibility } from './eligibility';
import type {
	McpDiscoveryVisitRequestDto,
	McpDiscoveryVisitV2RequestDto,
} from './mcp-discovery.dto';
import type { McpDiscoveryState, McpDiscoveryStateV2 } from './types';

// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
const handshakeSchema = z.object({ connectedAt: z.number().positive(), canUsePrompt: z.boolean() });
// EOF Experiment cleanup

@Service()
export class McpDiscoveryEnrollmentService {
	constructor(
		private readonly settings: SettingsRepository,
		private readonly config: GlobalConfig,
		private readonly consents: UserConsentRepository,
		private readonly apiKeys: ApiKeyRepository,
		private readonly activityEvents: McpDiscoveryActivityEvents,
		// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
		private readonly resources: ProtectedResourceRegistry,
		private readonly writeAccess: InstanceWriteAccessService,
		// EOF Experiment cleanup
	) {}

	async visit(
		user: Pick<User, 'id' | 'role'>,
		{ pickedClaude, isTrial }: McpDiscoveryVisitRequestDto = {},
	): Promise<McpDiscoveryState> {
		const inactive: McpDiscoveryState = { status: 'inactive' };
		if (this.config.deployment.type !== 'cloud') return inactive;
		if (user.role.slug !== 'global:owner') return inactive;
		const userId = user.id;
		await this.activityEvents.flush(userId);

		const unknown: McpDiscoveryState = { status: 'unknown' };
		const savedEligibility = await this.readEligibilityTime(userId);
		if (savedEligibility !== undefined) {
			return {
				status: 'assigned',
				eligibleAt: savedEligibility,
				...(await this.getMcpState(userId)),
			};
		}
		if (isTrial === undefined) return unknown;
		if (!isTrial) return { status: 'excluded' };

		// Instance creation dates are filtered by the PostHog release condition.
		const now = Date.now();
		const [firstVisit, mutation] = await Promise.all([
			this.settings.findByKey(discoveryUserKey(userId, 'firstLoginAt')),
			this.settings.findByKey(discoveryUserKey(userId, 'assistantMutationAt')),
		]);
		const eligibility = evaluateMcpDiscoveryEligibility({
			pickedClaude,
			now,
			isTrial,
			firstLoginAt: this.parseTimestamp(firstVisit?.value),
			assistantMutationAt: mutation ? this.parseTimestamp(mutation.value) : null,
		});
		if (eligibility.status !== 'eligible') return eligibility;
		await this.settings.claimKey(
			discoveryUserKey(userId, 'eligibleAt'),
			String(eligibility.eligibleAt),
		);

		return {
			status: 'assigned',
			eligibleAt: eligibility.eligibleAt,
			...(await this.getMcpState(userId)),
		};
	}

	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	async visitV2(
		user: Pick<User, 'id' | 'role'>,
		{ isTrial }: McpDiscoveryVisitV2RequestDto = {},
	): Promise<McpDiscoveryStateV2> {
		if (this.config.deployment.type !== 'cloud' || user.role.slug !== 'global:owner') {
			return { status: 'inactive' };
		}
		// Trial status targets the experiment. It does not grant MCP access.
		await this.activityEvents.flush(user.id);
		const activity = await readActivityV2(this.settings, user.id);
		let { eligibleAt } = activity;
		if (eligibleAt === undefined) {
			if (isTrial === undefined) return { status: 'unknown' };
			if (!isTrial) return { status: 'excluded' };
			eligibleAt = Date.now();
			if (!(await this.settings.claimKey(activity.key, String(eligibleAt)))) {
				// A second tab can finish enrollment first.
				eligibleAt = (await readActivityV2(this.settings, user.id)).eligibleAt;
				if (eligibleAt === undefined) return { status: 'unknown' };
			}
		}
		return {
			status: 'assigned',
			eligibleAt,
			hasUsedMcp: activity.hasUsedMcp,
			...(await this.getConnectionV2(user.id)),
		};
	}

	private async getConnectionV2(userId: string) {
		const state = { hasConnectedClient: false, canUsePrompt: false };
		const resource = this.resources.getById(INSTANCE_MCP_RESOURCE_ID);
		if (!(await resource?.isAvailable?.())) return state;

		const [grants, keys] = await Promise.all([
			this.consents.find({
				where: { userId, client: { isFirstParty: false } },
				select: ['clientId', 'grantedAt'],
			}),
			this.apiKeys.find({ where: { userId, audience: 'mcp-server-api' }, select: ['id'] }),
		]);
		// A new grant for the same client must complete a new handshake.
		const credentials = new Map<string, number>();
		for (const { clientId, grantedAt } of grants) {
			credentials.set(connectionKeyV2(userId, 'oauth', clientId), Number(grantedAt));
		}
		// Rotation always creates a new key ID.
		for (const { id } of keys) credentials.set(connectionKeyV2(userId, 'api_key', id), 0);
		if (credentials.size === 0) return state;

		const observations = await this.settings.findByKeys([...credentials.keys()]);
		for (const { key, value } of observations) {
			const grantedAt = credentials.get(key);
			const observation = handshakeSchema.safeParse(
				jsonParse<unknown>(value, { fallbackValue: null }),
			);
			if (!observation.success || grantedAt === undefined || !Number.isFinite(grantedAt)) continue;
			if (observation.data.connectedAt < grantedAt) continue;
			state.hasConnectedClient = true;
			if (observation.data.canUsePrompt) {
				state.canUsePrompt =
					this.config.endpoints.mcpBuilderEnabled && !this.writeAccess.isReadOnly();
				break;
			}
		}
		return state;
	}
	// EOF Experiment cleanup

	private async getMcpState(userId: string) {
		const [connected, keys, used] = await Promise.all([
			this.consents.findConnectedClients({ userId, now: Date.now() }),
			this.apiKeys.find({ where: { userId, audience: 'mcp-server-api' }, select: ['id'] }),
			this.settings.findByKey(discoveryUserKey(userId, 'claudeMcpUsedAt')),
		]);
		// Only observations tied to credentials that still exist count as connected.
		const observed = await Promise.all([
			...connected.rows.map(
				async ({ clientId }) =>
					await this.settings.findByKey(discoveryUserKey(userId, `claudeClient.${clientId}`)),
			),
			...keys.map(
				async ({ id }) =>
					await this.settings.findByKey(discoveryUserKey(userId, `claudeApiKey.${id}`)),
			),
		]);
		const hasConnectedClaude =
			observed.some((row) => Boolean(row?.value)) ||
			connected.rows.some(({ client }) => isClaudeMcpClient(client.name));
		return {
			hasConnectedClaude,
			hasUsedMcp: this.parseTimestamp(used?.value) !== undefined,
		};
	}

	private async readEligibilityTime(userId: string): Promise<number | undefined> {
		const row = await this.settings.findByKey(discoveryUserKey(userId, 'eligibleAt'));
		return this.parseTimestamp(row?.value);
	}

	private parseTimestamp(value?: string): number | undefined {
		return value && Number.isFinite(Number(value)) ? Number(value) : undefined;
	}
}
// EOF Experiment cleanup
