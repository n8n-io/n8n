import type { LicenseState, Logger, ModuleRegistry } from '@n8n/backend-common';
import type { Publisher } from '@n8n/backend-services';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import type { SettingsRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { McpSettingsService } from '../mcp.settings.service';

function setup() {
	const repository = mock<SettingsRepository>();
	repository.findByKey.mockResolvedValue(null);
	repository.findByKeys.mockResolvedValue([]);
	const config = new InstanceSettingsLoaderConfig();
	const license = mock<LicenseState>();
	license.isEnterprisePlan.mockReturnValue(false);
	const registry = mock<ModuleRegistry>();
	const publisher = mock<Publisher>();
	const service = new McpSettingsService(
		repository,
		config,
		license,
		registry,
		publisher,
		mock<Logger>(),
	);
	return { service, repository, config, license, registry, publisher };
}

describe('McpSettingsService', () => {
	it('starts with access off and ignores a stored workflow exposure setting', async () => {
		const { service, repository } = setup();
		repository.findByKeys.mockResolvedValue([
			{ key: 'mcp.autoExposeNewWorkflows', value: 'true', loadOnStartup: false },
		]);
		expect(await service.isEnabled()).toBe(false);
		expect(await service.getFrontendSettings()).toEqual({
			mcpManagedByEnv: false,
			mcpAccessEnabled: false,
			autoExposeNewWorkflows: false,
			preferencesEnabled: true,
			skillsEnabled: true,
		});
	});

	it('applies managed values before the loader runs and keeps unconfigured settings', async () => {
		const { service, config, repository, license } = setup();
		license.isEnterprisePlan.mockReturnValue(true);
		config.mcpManagedByEnv = true;
		config.mcpAccessEnabled = true;
		config.mcpSkillsEnabled = false;
		repository.findByKeys.mockResolvedValue([
			{ key: 'mcp.preferencesEnabled', value: 'true', loadOnStartup: false },
			{ key: 'mcp.skillsEnabled', value: 'true', loadOnStartup: false },
		]);
		expect(await service.isEnabled()).toBe(true);
		expect(await service.getFrontendSettings()).toEqual({
			mcpAccessEnabled: true,
			mcpManagedByEnv: true,
			autoExposeNewWorkflows: false,
			preferencesEnabled: true,
			skillsEnabled: false,
		});
		await expect(service.updateSettings({ mcpAccessEnabled: false })).rejects.toThrow(
			'environment',
		);
	});

	it('persists only supplied settings and refreshes the editor on all main processes', async () => {
		const { service, repository, registry, publisher, license } = setup();
		license.isEnterprisePlan.mockReturnValue(true);
		repository.findByKeys.mockResolvedValue([
			{ key: 'mcp.enabled', value: 'true', loadOnStartup: false },
			{ key: 'mcp.preferencesEnabled', value: 'true', loadOnStartup: false },
		]);
		expect(await service.updateSettings({ mcpAccessEnabled: true, skillsEnabled: false })).toEqual({
			mcpAccessEnabled: true,
			autoExposeNewWorkflows: false,
			preferencesEnabled: true,
			skillsEnabled: false,
		});
		expect(repository.upsert).toHaveBeenCalledWith(
			[
				{ key: 'mcp.enabled', value: 'true', loadOnStartup: false },
				{ key: 'mcp.skillsEnabled', value: 'false', loadOnStartup: false },
			],
			['key'],
		);
		expect(registry.refreshModuleSettings).toHaveBeenCalledWith('mcp');
		expect(publisher.publishCommand).toHaveBeenCalledWith({ command: 'reload-mcp-settings' });
	});
});
