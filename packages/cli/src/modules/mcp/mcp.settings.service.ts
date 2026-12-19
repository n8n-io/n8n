import { LicenseState, Logger, ModuleRegistry } from '@n8n/backend-common';
import { Publisher } from '@n8n/backend-services';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import { SettingsRepository } from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import type { EntityManager } from '@n8n/typeorm';
import { z } from 'zod';

const ALLOWED_REDIRECT_URIS = 'mcp.allowedRedirectUris';

const keys = {
	mcpAccessEnabled: 'mcp.enabled',
	autoExposeNewWorkflows: 'mcp.autoExposeNewWorkflows',
	preferencesEnabled: 'mcp.preferencesEnabled',
	skillsEnabled: 'mcp.skillsEnabled',
};

type McpSettings = Record<keyof typeof keys, boolean>;

@Service()
export class McpSettingsService {
	constructor(
		private readonly repository: SettingsRepository,
		private readonly config: InstanceSettingsLoaderConfig,
		private readonly license: LicenseState,
		private readonly registry: ModuleRegistry,
		private readonly publisher: Publisher,
		private readonly logger: Logger,
	) {}

	async isEnabled(): Promise<boolean> {
		if (this.config.mcpManagedByEnv) return this.config.mcpAccessEnabled;
		return (await this.repository.findByKey(keys.mcpAccessEnabled))?.value === 'true';
	}

	async getSettings(): Promise<McpSettings> {
		const rows = await this.repository.findByKeys(Object.values(keys));
		const values = new Map(rows.map(({ key, value }) => [key, value]));
		const env = this.config.mcpManagedByEnv ? this.config : undefined;
		const extensionEnabled = (key: string) =>
			values.has(key) ? values.get(key) === 'true' : !this.license.isEnterprisePlan();
		return {
			mcpAccessEnabled: env?.mcpAccessEnabled ?? values.get(keys.mcpAccessEnabled) === 'true',
			autoExposeNewWorkflows: values.get(keys.autoExposeNewWorkflows) === 'true',
			preferencesEnabled: env?.mcpPreferencesEnabled ?? extensionEnabled(keys.preferencesEnabled),
			skillsEnabled: env?.mcpSkillsEnabled ?? extensionEnabled(keys.skillsEnabled),
		};
	}

	async updateSettings(patch: Partial<McpSettings>) {
		if (this.config.mcpManagedByEnv) {
			throw new ForbiddenError('MCP settings are managed by environment variables');
		}
		await this.save(patch);
		return await this.getSettings();
	}

	async getAutoExposeNewWorkflows(manager?: EntityManager): Promise<boolean> {
		const row = await this.repository.findByKey(keys.autoExposeNewWorkflows, manager);
		return row?.value === 'true';
	}

	// The instance settings loader persists the environment values on startup.
	async setEnabled(enabled: boolean) {
		await this.save({ mcpAccessEnabled: enabled });
	}

	async setPreferencesEnabled(enabled: boolean) {
		await this.save({ preferencesEnabled: enabled });
	}

	async setSkillsEnabled(enabled: boolean) {
		await this.save({ skillsEnabled: enabled });
	}

	private async save(patch: Partial<McpSettings>) {
		const rows = (Object.keys(keys) as (keyof McpSettings)[])
			.filter((name) => patch[name] !== undefined)
			.map((name) => ({ key: keys[name], value: String(patch[name]), loadOnStartup: false }));
		await this.repository.upsert(rows, ['key']);
		await this.reloadSettings();
		try {
			await this.publisher.publishCommand({ command: 'reload-mcp-settings' });
		} catch {
			this.logger.warn('Could not notify other main processes of the MCP settings change');
		}
	}

	@OnPubSubEvent('reload-mcp-settings', { instanceType: 'main' })
	@OnPubSubEvent('pubsub-reconnected', { instanceType: 'main' })
	async reloadSettings() {
		await this.registry.refreshModuleSettings('mcp');
	}

	async setAllowedRedirectUris(uris: string[]) {
		await this.repository.upsertByKey(ALLOWED_REDIRECT_URIS, JSON.stringify(uris), false, {});
	}

	async getAllowedRedirectUris(): Promise<string[]> {
		const row = await this.repository.findByKey(ALLOWED_REDIRECT_URIS);
		return row ? z.array(z.string()).parse(JSON.parse(row.value)) : [];
	}

	async getFrontendSettings() {
		return { ...(await this.getSettings()), mcpManagedByEnv: this.config.mcpManagedByEnv };
	}
}
