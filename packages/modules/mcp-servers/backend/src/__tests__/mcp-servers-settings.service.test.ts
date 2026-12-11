import type { LicenseState, Logger } from '@n8n/backend-common';
import type { Settings, SettingsRepository, TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
import {
	MCP_SERVERS_ENABLED_KEY,
	McpServersSettingsService,
} from '../services/mcp-servers-settings.service';

describe('McpServersSettingsService', () => {
	const licenseState = mock<LicenseState>();
	const settingsRepository = mock<SettingsRepository>();
	const servers = mock<McpServerRepository>();
	const txRunner = mock<TransactionRunner>();
	const logger = mock<Logger>();

	const createService = () =>
		new McpServersSettingsService(licenseState, settingsRepository, servers, txRunner, logger);

	beforeEach(() => {
		vi.clearAllMocks();
		licenseState.isEnterprisePlan.mockReturnValue(false);
		settingsRepository.findByKeyInContext.mockResolvedValue(null);
		servers.hasAnyActiveServer.mockResolvedValue(false);
		txRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
	});

	it('defaults to enabled on non-enterprise plans and disabled on enterprise plans', () => {
		const service = createService();

		expect(service.isEnabled()).toBe(true);

		licenseState.isEnterprisePlan.mockReturnValue(true);
		expect(service.isEnabled()).toBe(false);
	});

	it('reads the saved setting on load and prefers it over the plan default', async () => {
		const service = createService();
		settingsRepository.findByKeyInContext.mockResolvedValue(
			mock<Settings>({ key: MCP_SERVERS_ENABLED_KEY, value: 'false' }),
		);

		await service.load();

		expect(service.isEnabled()).toBe(false);

		licenseState.isEnterprisePlan.mockReturnValue(true);
		settingsRepository.findByKeyInContext.mockResolvedValue(
			mock<Settings>({ key: MCP_SERVERS_ENABLED_KEY, value: 'true' }),
		);

		await service.load();

		expect(service.isEnabled()).toBe(true);
	});

	it('saves the admin choice and updates the in-memory state', async () => {
		const service = createService();

		await service.setEnabled(false);

		expect(settingsRepository.upsertByKey).toHaveBeenCalledWith(
			MCP_SERVERS_ENABLED_KEY,
			'false',
			true,
			{},
		);
		expect(service.isEnabled()).toBe(false);

		await service.setEnabled(true);

		expect(settingsRepository.upsertByKey).toHaveBeenCalledWith(
			MCP_SERVERS_ENABLED_KEY,
			'true',
			true,
			{},
		);
		expect(service.isEnabled()).toBe(true);
	});

	describe('on a license change to the enterprise plan', () => {
		it('keeps the feature on when an active server exists and nothing is saved', async () => {
			servers.hasAnyActiveServer.mockResolvedValue(true);
			settingsRepository.getOrCreateWithReadLock.mockResolvedValue(
				mock<Settings>({ key: MCP_SERVERS_ENABLED_KEY, value: 'true' }),
			);
			const service = createService();
			await service.init();
			expect(settingsRepository.getOrCreateWithReadLock).not.toHaveBeenCalled();

			licenseState.isEnterprisePlan.mockReturnValue(true);
			await service.keepEnabledIfInUse();

			expect(settingsRepository.getOrCreateWithReadLock).toHaveBeenCalledWith(
				MCP_SERVERS_ENABLED_KEY,
				'true',
				true,
				{},
			);
			expect(service.isEnabled()).toBe(true);
		});

		it('turns the feature off when no active server exists', async () => {
			const service = createService();
			await service.init();

			licenseState.isEnterprisePlan.mockReturnValue(true);
			await service.keepEnabledIfInUse();

			expect(settingsRepository.getOrCreateWithReadLock).not.toHaveBeenCalled();
			expect(service.isEnabled()).toBe(false);
		});
	});

	describe('at startup on the enterprise plan', () => {
		beforeEach(() => {
			licenseState.isEnterprisePlan.mockReturnValue(true);
		});

		it('keeps the feature on and persists true when an active server exists', async () => {
			servers.hasAnyActiveServer.mockResolvedValue(true);
			settingsRepository.getOrCreateWithReadLock.mockResolvedValue(
				mock<Settings>({ key: MCP_SERVERS_ENABLED_KEY, value: 'true' }),
			);
			const service = createService();

			await service.init();

			expect(settingsRepository.getOrCreateWithReadLock).toHaveBeenCalledWith(
				MCP_SERVERS_ENABLED_KEY,
				'true',
				true,
				{},
			);
			expect(service.isEnabled()).toBe(true);
		});

		it('leaves the feature off without saving when no active server exists', async () => {
			const service = createService();

			await service.init();

			expect(settingsRepository.getOrCreateWithReadLock).not.toHaveBeenCalled();
			expect(service.isEnabled()).toBe(false);
		});

		it('keeps the plan default and warns when the keep-on query fails', async () => {
			servers.hasAnyActiveServer.mockRejectedValue(new Error('db down'));
			const service = createService();

			await expect(service.init()).resolves.toBeUndefined();

			expect(service.isEnabled()).toBe(false);
			expect(logger.warn).toHaveBeenCalledWith('Failed to keep custom MCP servers on at startup', {
				error: 'db down',
			});
		});

		it('keeps a saved false value even when an active server exists', async () => {
			settingsRepository.findByKeyInContext.mockResolvedValue(
				mock<Settings>({ key: MCP_SERVERS_ENABLED_KEY, value: 'false' }),
			);
			servers.hasAnyActiveServer.mockResolvedValue(true);
			const service = createService();

			await service.init();

			expect(settingsRepository.getOrCreateWithReadLock).not.toHaveBeenCalled();
			expect(service.isEnabled()).toBe(false);
		});
	});
});
