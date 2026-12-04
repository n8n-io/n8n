import { McpServersSettingsDto } from '@n8n/api-types';
import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { Publisher } from '@n8n/backend-services';
import type { AuthenticatedRequest } from '@n8n/db';
import { PubSubMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { McpServersSettingsController } from '../controllers/mcp-servers-settings.controller';
import type { CustomMcpServersFlagGate } from '../services/custom-mcp-servers-flag-gate';
import type { McpServersSettingsService } from '../services/mcp-servers-settings.service';

describe('McpServersSettingsController', () => {
	const settings = mock<McpServersSettingsService>();
	const flagGate = mock<CustomMcpServersFlagGate>();
	const moduleRegistry = mock<ModuleRegistry>();
	const publisher = mock<Publisher>();
	const logger = mock<Logger>();
	const controller = new McpServersSettingsController(
		settings,
		flagGate,
		moduleRegistry,
		publisher,
		logger,
	);

	beforeEach(() => {
		vi.clearAllMocks();
		flagGate.assertFlagEnabled.mockResolvedValue(undefined);
		settings.isEnabled.mockReturnValue(true);
		moduleRegistry.refreshModuleSettings.mockResolvedValue(null);
		publisher.publishCommand.mockResolvedValue(undefined);
	});

	it('returns the current enabled state when the rollout flag is on', async () => {
		settings.isEnabled.mockReturnValue(false);

		const result = await controller.getSettings();

		expect(flagGate.assertFlagEnabled).toHaveBeenCalledTimes(1);
		expect(result).toEqual({ enabled: false });
	});

	it('rejects reads and writes when the rollout flag is off', async () => {
		flagGate.assertFlagEnabled.mockRejectedValue(new NotFoundError('Not found'));

		await expect(controller.getSettings()).rejects.toBeInstanceOf(NotFoundError);
		await expect(
			controller.updateSettings(
				mock<AuthenticatedRequest>(),
				mock<Response>(),
				McpServersSettingsDto.parse({ enabled: false }),
			),
		).rejects.toBeInstanceOf(NotFoundError);
		expect(settings.setEnabled).not.toHaveBeenCalled();
	});

	it('saves the switch, refreshes local module settings, and notifies other mains', async () => {
		settings.isEnabled.mockReturnValue(false);

		const result = await controller.updateSettings(
			mock<AuthenticatedRequest>(),
			mock<Response>(),
			McpServersSettingsDto.parse({ enabled: false }),
		);

		expect(settings.setEnabled).toHaveBeenCalledWith(false);
		expect(moduleRegistry.refreshModuleSettings).toHaveBeenCalledWith('mcp-servers');
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'reload-mcp-servers-settings',
		});
		expect(result).toEqual({ enabled: false });
	});

	it('still succeeds and logs warnings when local refresh or pubsub notify fails', async () => {
		moduleRegistry.refreshModuleSettings.mockRejectedValueOnce(new Error('refresh boom'));
		publisher.publishCommand.mockRejectedValueOnce(new Error('pubsub boom'));
		settings.isEnabled.mockReturnValue(false);

		const result = await controller.updateSettings(
			mock<AuthenticatedRequest>(),
			mock<Response>(),
			McpServersSettingsDto.parse({ enabled: false }),
		);

		expect(result).toEqual({ enabled: false });
		expect(logger.warn).toHaveBeenCalledTimes(2);
	});

	it('reloads the saved switch and refreshes module settings on reload', async () => {
		await controller.reloadSettings();

		expect(settings.load).toHaveBeenCalledTimes(1);
		expect(moduleRegistry.refreshModuleSettings).toHaveBeenCalledWith('mcp-servers');
	});

	it.each(['reload-mcp-servers-settings', 'pubsub-reconnected'])(
		'reloads the switch on %s',
		(eventName) => {
			const handlers = Container.get(PubSubMetadata)
				.getHandlers()
				.filter(
					({ eventName: name, eventHandlerClass }) =>
						name === eventName && eventHandlerClass.name === 'McpServersSettingsController',
				);

			expect(handlers.map(({ methodName }) => methodName)).toEqual(['reloadSettings']);
		},
	);

	it('logs a warning and still refreshes module settings when loading fails during reload', async () => {
		const error = new Error('db boom');
		settings.load.mockRejectedValueOnce(error);

		await expect(controller.reloadSettings()).resolves.toBeUndefined();

		expect(logger.warn).toHaveBeenCalledWith('Failed to load the custom MCP servers setting', {
			error,
		});
		expect(moduleRegistry.refreshModuleSettings).toHaveBeenCalledWith('mcp-servers');
	});
});
