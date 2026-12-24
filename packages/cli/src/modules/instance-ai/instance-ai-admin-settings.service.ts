import type {
	InstanceAiAdminSettingsResponse,
	InstanceAiAdminSettingsUpdateRequest,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { Publisher } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

import { InstanceAiBrowserSessionService } from './browser/instance-ai-browser-session.service';
import { InstanceAiErrorReporterService } from './instance-ai-error-reporter.service';
import { InstanceAiSettingsService } from './instance-ai-settings.service';

@Service()
export class InstanceAiAdminSettingsService {
	constructor(
		private readonly settingsService: InstanceAiSettingsService,
		private readonly browserSessionService: InstanceAiBrowserSessionService,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly publisher: Publisher,
		private readonly instanceAiErrorReporter: InstanceAiErrorReporterService,
	) {}

	async getAdminSettings(): Promise<InstanceAiAdminSettingsResponse> {
		return await this.settingsService.getAdminSettings();
	}

	async updateAdminSettings(
		payload: InstanceAiAdminSettingsUpdateRequest,
		user: User,
	): Promise<InstanceAiAdminSettingsResponse> {
		const result = await this.settingsService.updateAdminSettings(payload, user);
		const [publishResult] = await Promise.allSettled([
			this.publisher.publishCommand({ command: 'reload-instance-ai-settings' }),
			this.applyAdminSettingsSideEffects(result),
		]);

		if (publishResult.status === 'rejected') {
			this.instanceAiErrorReporter.report(publishResult.reason, {
				component: 'settings-publish',
				threadId: 'admin-settings',
			});
		}

		return result;
	}

	async reloadAdminSettings() {
		await this.settingsService.reloadFromDb();
		await this.applyAdminSettingsSideEffects({
			enabled: this.settingsService.isInstanceAiEnabled(),
			browserUseEnabled: this.settingsService.isBrowserUseEnabled(),
		});
	}

	private async applyAdminSettingsSideEffects(
		settings: Pick<InstanceAiAdminSettingsResponse, 'enabled' | 'browserUseEnabled'>,
	) {
		const sideEffects: (() => Promise<void>)[] = [
			async () => {
				await this.moduleRegistry.refreshModuleSettings('instance-ai');
			},
			async () => {
				await this.moduleRegistry.refreshModuleSettings('agents');
			},
			// The knowledge settings carry whether the sandbox has a connection.
			async () => {
				await this.moduleRegistry.refreshModuleSettings('knowledge');
			},
		];
		if (!settings.enabled || !settings.browserUseEnabled) {
			sideEffects.push(async () => await this.browserSessionService.shutdown());
		}

		const results = await Promise.allSettled(sideEffects.map(async (apply) => await apply()));
		for (const result of results) {
			if (result.status === 'rejected') {
				this.instanceAiErrorReporter.report(result.reason, {
					component: 'settings-side-effects',
					threadId: 'admin-settings',
				});
			}
		}
	}
}
