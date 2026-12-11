import { LicenseState, Logger } from '@n8n/backend-common';
import { SettingsRepository, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { McpServerRepository } from '../database/repositories/mcp-server.repository';

export const MCP_SERVERS_ENABLED_KEY = 'mcpServers.enabled';

/**
 * Whether an instance admin allows custom MCP servers on this instance.
 * With no saved value, the switch is off on the Enterprise plan and on for other plans.
 * At startup and on a license change, an Enterprise instance that already has an active server
 * saves the switch as on, so existing setups stay live.
 */
@Service()
export class McpServersSettingsService {
	private savedEnabled: boolean | undefined;

	constructor(
		private readonly licenseState: LicenseState,
		private readonly settingsRepository: SettingsRepository,
		private readonly servers: McpServerRepository,
		private readonly txRunner: TransactionRunner,
		private readonly logger: Logger,
	) {}

	isEnabled(): boolean {
		return this.savedEnabled ?? !this.licenseState.isEnterprisePlan();
	}

	async init(): Promise<void> {
		await this.load();
		try {
			await this.keepEnabledIfInUse();
		} catch (error) {
			this.logger.warn('Failed to keep custom MCP servers on at startup', {
				error: ensureError(error).message,
			});
		}
	}

	async load(): Promise<void> {
		const saved = await this.settingsRepository.findByKeyInContext(MCP_SERVERS_ENABLED_KEY, {});
		this.savedEnabled = saved ? saved.value === 'true' : undefined;
	}

	async setEnabled(enabled: boolean): Promise<void> {
		await this.settingsRepository.upsertByKey(MCP_SERVERS_ENABLED_KEY, String(enabled), true, {});
		this.savedEnabled = enabled;
	}

	async keepEnabledIfInUse(): Promise<void> {
		if (this.savedEnabled !== undefined) return;
		if (!this.licenseState.isEnterprisePlan()) return;
		if (!(await this.servers.hasAnyActiveServer())) return;
		const saved = await this.txRunner.run(
			{},
			async (ctx) =>
				await this.settingsRepository.getOrCreateWithReadLock(
					MCP_SERVERS_ENABLED_KEY,
					'true',
					true,
					ctx,
				),
		);
		this.savedEnabled = saved.value === 'true';
	}
}
