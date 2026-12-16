import type { AnalyticsUserIdService } from '@/services/analytics-user-id.service';
import type { DismissBannerRequestDto } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { AuthService } from '@/auth/auth.service';
import { OwnerController } from '@/controllers/owner.controller';
import { BadRequestError } from '@n8n/errors';
import type { BannerService } from '@/services/banner.service';
import type { OwnershipService } from '@/services/ownership.service';
import type { UserService } from '@/services/user.service';

describe('OwnerController', () => {
	const authService = mock<AuthService>();
	const bannerService = mock<BannerService>();
	const userService = mock<UserService>();
	const ownershipService = mock<OwnershipService>();
	const postHogClient = mock<PostHogClient>();

	const controller = new OwnerController(
		authService,
		bannerService,
		userService,
		postHogClient,
		ownershipService,
		mock<AnalyticsUserIdService>(),
	);

	describe('setupOwner', () => {
		it('should pass on errors from the service', async () => {
			ownershipService.setupOwner.mockRejectedValueOnce(
				new BadRequestError('Instance owner already setup'),
			);

			const execution = controller.setupOwner(mock(), mock(), mock());

			await expect(execution).rejects.toThrow(BadRequestError);
			await expect(execution).rejects.toThrow('Instance owner already setup');

			expect(authService.issueCookie).not.toHaveBeenCalled();
		});
	});

	describe('dismissBanner', () => {
		it('should not call dismissBanner if no banner is provided', async () => {
			const payload = mock<DismissBannerRequestDto>({ banner: undefined });

			const result = await controller.dismissBanner(mock(), mock(), payload);

			expect(bannerService.dismissBanner).not.toHaveBeenCalled();
			expect(result).toBeUndefined();
		});

		it('should call dismissBanner with the correct banner name', async () => {
			const payload = mock<DismissBannerRequestDto>({ banner: 'TRIAL_OVER' });

			await controller.dismissBanner(mock(), mock(), payload);

			expect(bannerService.dismissBanner).toHaveBeenCalledWith('TRIAL_OVER');
		});
	});
});
