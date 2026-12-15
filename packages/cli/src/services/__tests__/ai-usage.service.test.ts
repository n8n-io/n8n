import { mockInstance } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import type { Settings } from '@n8n/db';
import { SettingsRepository } from '@n8n/db';

import config from '@/config';
import { License } from '@/license';
import { AiUsageService } from '@/services/ai-usage.service';
import { CacheService } from '@n8n/backend-services';

vi.mock('@/config', () => ({ default: { set: vi.fn() } }));

describe('AiUsageService', () => {
	const settingsRepository = mockInstance(SettingsRepository);
	const cacheService = mockInstance(CacheService);
	const license = mockInstance(License);

	const globalConfig = { ai: { allowSendingParameterValues: true } } as GlobalConfig;

	const aiUsageService = new AiUsageService(
		settingsRepository,
		cacheService,
		globalConfig,
		license,
	);

	beforeEach(() => {
		vi.clearAllMocks();
		globalConfig.ai.allowSendingParameterValues = true;
		globalConfig.ai.allowModelTraining = undefined;
	});

	describe('isParameterValueSharingAllowed()', () => {
		it('should return false without reading the stored value when the env var is false', async () => {
			globalConfig.ai.allowSendingParameterValues = false;

			const result = await aiUsageService.isParameterValueSharingAllowed();

			expect(result).toBe(false);
			expect(cacheService.get).not.toHaveBeenCalled();
			expect(settingsRepository.findByKey).not.toHaveBeenCalled();
		});

		it('should return false when the env var is true and the stored value is false', async () => {
			cacheService.get.mockResolvedValue('false');

			const result = await aiUsageService.isParameterValueSharingAllowed();

			expect(result).toBe(false);
		});

		it('should return true when the env var and the stored value are both true', async () => {
			cacheService.get.mockResolvedValue('true');

			const result = await aiUsageService.isParameterValueSharingAllowed();

			expect(result).toBe(true);
		});
	});

	describe('getAiUsageSettings()', () => {
		it('should return true when cache has value "true"', async () => {
			cacheService.get.mockResolvedValue('true');

			const result = await aiUsageService.getAiUsageSettings();

			expect(result).toBe(true);
			expect(settingsRepository.findByKey).not.toHaveBeenCalled();
		});

		it('should return false when cache has value "false"', async () => {
			cacheService.get.mockResolvedValue('false');

			const result = await aiUsageService.getAiUsageSettings();

			expect(result).toBe(false);
			expect(settingsRepository.findByKey).not.toHaveBeenCalled();
		});

		it('should query database when cache is empty', async () => {
			cacheService.get.mockResolvedValue(undefined);
			settingsRepository.findByKey.mockResolvedValue({ value: 'true' } as Settings);

			const result = await aiUsageService.getAiUsageSettings();

			expect(result).toBe(true);
			expect(settingsRepository.findByKey).toHaveBeenCalledWith('ai.allowSendingParameterValues');
			expect(cacheService.set).toHaveBeenCalledWith('ai.allowSendingParameterValues', 'true');
		});

		it('should return false when database has value "false"', async () => {
			cacheService.get.mockResolvedValue(undefined);
			settingsRepository.findByKey.mockResolvedValue({ value: 'false' } as Settings);

			const result = await aiUsageService.getAiUsageSettings();

			expect(result).toBe(false);
			expect(cacheService.set).toHaveBeenCalledWith('ai.allowSendingParameterValues', 'false');
		});

		it('should default to true when setting is not found in database', async () => {
			cacheService.get.mockResolvedValue(undefined);
			settingsRepository.findByKey.mockResolvedValue(null);

			const result = await aiUsageService.getAiUsageSettings();

			expect(result).toBe(true);
			expect(cacheService.set).toHaveBeenCalledWith('ai.allowSendingParameterValues', 'true');
		});
	});

	describe('updateAiUsageSettings()', () => {
		it('should update setting to true', async () => {
			settingsRepository.upsert.mockResolvedValue(undefined as never);

			await aiUsageService.updateAiUsageSettings(true);

			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				{ key: 'ai.allowSendingParameterValues', value: 'true', loadOnStartup: true },
				['key'],
			);
			expect(cacheService.set).toHaveBeenCalledWith('ai.allowSendingParameterValues', 'true');
			expect(config.set).toHaveBeenCalledWith('ai.allowSendingParameterValues', true);
		});

		it('should update setting to false', async () => {
			settingsRepository.upsert.mockResolvedValue(undefined as never);

			await aiUsageService.updateAiUsageSettings(false);

			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				{ key: 'ai.allowSendingParameterValues', value: 'false', loadOnStartup: true },
				['key'],
			);
			expect(cacheService.set).toHaveBeenCalledWith('ai.allowSendingParameterValues', 'false');
			expect(config.set).toHaveBeenCalledWith('ai.allowSendingParameterValues', false);
		});
	});

	describe('isModelTrainingAllowed()', () => {
		// Each plan's default is the opposite of the stored choice, so only the stored value can pass.
		it.each([
			['true', true, true],
			['false', false, false],
		])(
			'should return the stored choice %s over the plan default (Enterprise: %s)',
			async (stored, isEnterprise, expected) => {
				license.isEnterprisePlan.mockReturnValue(isEnterprise);
				cacheService.get.mockResolvedValue(undefined);
				settingsRepository.findByKey.mockResolvedValue({ value: stored } as Settings);

				expect(await aiUsageService.isModelTrainingAllowed()).toBe(expected);
				expect(cacheService.set).toHaveBeenCalledWith('ai.allowModelTraining', stored);
			},
		);

		it.each([
			[false, true],
			[true, false],
		])(
			'should default by plan when no choice is stored (Enterprise: %s)',
			async (isEnterprise, expected) => {
				license.isEnterprisePlan.mockReturnValue(isEnterprise);
				cacheService.get.mockResolvedValue(undefined);
				settingsRepository.findByKey.mockResolvedValue(null);

				expect(await aiUsageService.isModelTrainingAllowed()).toBe(expected);
				expect(cacheService.set).toHaveBeenCalledWith('ai.allowModelTraining', 'unset');
			},
		);

		it('should resolve the plan default on each read when the cache holds no choice', async () => {
			cacheService.get.mockResolvedValue('unset');
			license.isEnterprisePlan.mockReturnValue(false);
			expect(await aiUsageService.isModelTrainingAllowed()).toBe(true);

			license.isEnterprisePlan.mockReturnValue(true);
			expect(await aiUsageService.isModelTrainingAllowed()).toBe(false);
			expect(settingsRepository.findByKey).not.toHaveBeenCalled();
		});

		// The env value is the opposite of both the stored choice and the plan default.
		it.each([
			[false, 'true', false],
			[true, 'false', true],
		])(
			'should return the env value %s over the stored choice %s and the plan',
			async (fromEnv, stored, isEnterprise) => {
				globalConfig.ai.allowModelTraining = fromEnv;
				license.isEnterprisePlan.mockReturnValue(isEnterprise);
				cacheService.get.mockResolvedValue(stored);

				expect(await aiUsageService.isModelTrainingAllowed()).toBe(fromEnv);
				expect(aiUsageService.isModelTrainingManagedByEnv).toBe(true);
			},
		);

		it('should not be managed by env when the env var is unset', () => {
			expect(aiUsageService.isModelTrainingManagedByEnv).toBe(false);
		});
	});

	describe('updateModelTrainingSetting()', () => {
		it('should store the choice and update the cache', async () => {
			await aiUsageService.updateModelTrainingSetting(false);

			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				{ key: 'ai.allowModelTraining', value: 'false', loadOnStartup: false },
				['key'],
			);
			expect(cacheService.set).toHaveBeenCalledWith('ai.allowModelTraining', 'false');
		});
	});
});
