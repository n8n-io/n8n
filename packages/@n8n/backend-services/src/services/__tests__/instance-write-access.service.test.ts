import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';

import { InstanceWriteAccessService } from '../instance-write-access.service';

const PREVIEW_FLAG = 'N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS';

/** What the service reports on the next timer turn. A timer keeps the context of its caller. */
async function readOnlyOnNextTimer(service: InstanceWriteAccessService) {
	return await new Promise<boolean>((resolve) =>
		setTimeout(() => resolve(service.isReadOnly()), 0),
	);
}

describe('InstanceWriteAccessService', () => {
	afterEach(() => {
		delete process.env[PREVIEW_FLAG];
	});

	it('follows the read-only flag that source control sets', () => {
		const service = new InstanceWriteAccessService();
		expect(service.isReadOnly()).toBe(false);

		service.setReadOnly(true);

		expect(service.isReadOnly()).toBe(true);
	});

	describe('runWithPromotionUnlock', () => {
		let service: InstanceWriteAccessService;

		beforeEach(() => {
			process.env[PREVIEW_FLAG] = 'true';
			service = new InstanceWriteAccessService();
			service.setReadOnly(true);
		});

		it('lets the Apply write while other requests stay read-only', async () => {
			const entered = createDeferredPromise();
			const finish = createDeferredPromise();
			const apply = service.runWithPromotionUnlock(async () => {
				expect(service.isReadOnly()).toBe(false);
				entered.resolve();
				await finish.promise;
				expect(service.isReadOnly()).toBe(false);
				return 'applied';
			});

			await entered.promise;
			expect(service.isReadOnly()).toBe(true);
			finish.resolve();

			await expect(apply).resolves.toBe('applied');
			expect(service.isReadOnly()).toBe(true);
		});

		it('closes the unlock for work that the Apply started and that runs later', async () => {
			let readOnlyLater: Promise<boolean> | undefined;

			await service.runWithPromotionUnlock(async () => {
				expect(await readOnlyOnNextTimer(service)).toBe(false);
				readOnlyLater = readOnlyOnNextTimer(service);
			});

			expect(await readOnlyLater).toBe(true);
		});

		it('closes the unlock when the Apply fails', async () => {
			await expect(
				service.runWithPromotionUnlock(async () => {
					throw new Error('Apply failed');
				}),
			).rejects.toThrow('Apply failed');

			expect(service.isReadOnly()).toBe(true);
		});

		it('keeps the instance read-only without the preview flag', async () => {
			delete process.env[PREVIEW_FLAG];

			await expect(service.runWithPromotionUnlock(async () => service.isReadOnly())).resolves.toBe(
				true,
			);
		});
	});
});
