import type { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { ForbiddenError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { AssistantCreditsPublicController } from '../assistant-credits.public.controller';

import { InstanceAiModelService, InstanceAiSettingsService } from '@/modules/instance-ai';

vi.mock('@/modules/instance-ai/index.js', () => ({
	InstanceAiModelService: class InstanceAiModelService {},
	InstanceAiSettingsService: class InstanceAiSettingsService {},
}));

describe('AssistantCreditsPublicController.getAssistantCredits', () => {
	const registry = mock<ModuleRegistry>();
	const settings = mockInstance(InstanceAiSettingsService);
	const model = mockInstance(InstanceAiModelService);
	const controller = new AssistantCreditsPublicController(registry);
	const req = mock<AuthenticatedRequest>({ user: mock<User>({ id: 'user-1' }) });

	beforeEach(() => {
		vi.clearAllMocks();
		registry.isActive.mockReturnValue(true);
		settings.isInstanceAiEnabled.mockReturnValue(true);
		model.isProxyEnabled.mockReturnValue(true);
	});

	it('returns only the quota and fractional usage for the instance', async () => {
		const balance = { creditsQuota: 100, creditsClaimed: 12.75, quotaLocked: true };
		model.getCredits.mockResolvedValue(balance);

		await expect(controller.getAssistantCredits(req)).resolves.toStrictEqual({
			creditsQuota: 100,
			creditsClaimed: 12.75,
		});
		expect(model.getCredits).toHaveBeenCalledWith(req.user);
	});

	it.each([
		['the module is inactive', false, true, true],
		['the Assistant is disabled', true, false, true],
		['the proxy is disabled', true, true, false],
	] as const)('forbids credit requests when %s', async (_, active, enabled, proxy) => {
		registry.isActive.mockReturnValue(active);
		settings.isInstanceAiEnabled.mockReturnValue(enabled);
		model.isProxyEnabled.mockReturnValue(proxy);

		await expect(controller.getAssistantCredits(req)).rejects.toThrow(ForbiddenError);
		expect(model.getCredits).not.toHaveBeenCalled();
	});

	it('forbids access when the proxy reports unlimited credits', async () => {
		model.getCredits.mockResolvedValue({ creditsQuota: -1, creditsClaimed: 0 });

		await expect(controller.getAssistantCredits(req)).rejects.toThrow(ForbiddenError);
	});

	it('returns zero quota as a metered balance', async () => {
		model.getCredits.mockResolvedValue({ creditsQuota: 0, creditsClaimed: 0 });

		await expect(controller.getAssistantCredits(req)).resolves.toEqual({
			creditsQuota: 0,
			creditsClaimed: 0,
		});
	});

	it('reports a proxy failure without exposing its details', async () => {
		model.getCredits.mockRejectedValue(new Error('private proxy details'));

		await expect(controller.getAssistantCredits(req)).rejects.toMatchObject({
			httpStatusCode: 503,
			message: 'Could not retrieve Assistant credits',
		});
	});
});
