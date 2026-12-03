import { McpServersSettingsDto } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { Publisher } from '@n8n/backend-services';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Get, GlobalScope, OnPubSubEvent, Put, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { CustomMcpServersFlagGate } from '../services/custom-mcp-servers-flag-gate';
import { McpServersSettingsService } from '../services/mcp-servers-settings.service';

@RestController('/mcp-servers/settings')
export class McpServersSettingsController {
	constructor(
		private readonly settings: McpServersSettingsService,
		private readonly flagGate: CustomMcpServersFlagGate,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly publisher: Publisher,
		private readonly logger: Logger,
	) {}

	@Get('/')
	@GlobalScope('mcpServer:manage')
	async getSettings(): Promise<McpServersSettingsDto> {
		await this.flagGate.assertFlagEnabled();
		return { enabled: this.settings.isEnabled() };
	}

	@Put('/')
	@GlobalScope('mcpServer:manage')
	async updateSettings(
		_req: AuthenticatedRequest,
		_res: Response,
		@Body settings: McpServersSettingsDto,
	): Promise<McpServersSettingsDto> {
		await this.flagGate.assertFlagEnabled();
		await this.settings.setEnabled(settings.enabled);
		await this.refreshModuleSettings();
		try {
			await this.publisher.publishCommand({ command: 'reload-mcp-servers-settings' });
		} catch (error) {
			this.logger.warn('Failed to notify other main processes of the custom MCP servers setting', {
				error,
			});
		}
		return { enabled: this.settings.isEnabled() };
	}

	@OnPubSubEvent('reload-mcp-servers-settings', { instanceType: 'main' })
	@OnPubSubEvent('pubsub-reconnected', { instanceType: 'main' })
	async reloadSettings(): Promise<void> {
		try {
			await this.settings.load();
		} catch (error) {
			this.logger.warn('Failed to load the custom MCP servers setting', { error });
		}
		await this.refreshModuleSettings();
	}

	async refreshModuleSettings(): Promise<void> {
		try {
			await this.moduleRegistry.refreshModuleSettings('mcp-servers');
		} catch (error) {
			this.logger.warn('Failed to refresh the local custom MCP servers setting', { error });
		}
	}
}
