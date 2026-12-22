import { toPromotionReviewPolicy, UpdatePromotionSettingsDto } from '../promotion-settings.dto';

describe('UpdatePromotionSettingsDto', () => {
	it('accepts a partial change of the remaining settings', () => {
		expect(
			UpdatePromotionSettingsDto.safeParse({ requireApproval: 'alwaysRequired' }).success,
		).toBe(true);
		expect(UpdatePromotionSettingsDto.safeParse({}).success).toBe(true);
	});

	it.each(['whoCanPromote', 'whoCanApprove', 'whoCanApply'])(
		'rejects the removed setting %s',
		(key) => {
			expect(UpdatePromotionSettingsDto.safeParse({ [key]: 'projectAdmins' }).success).toBe(false);
		},
	);
});

describe('toPromotionReviewPolicy', () => {
	it.each([
		{ reviewsEnabled: false, requireApproval: 'alwaysRequired', expected: 'off' },
		{ reviewsEnabled: false, requireApproval: 'whenConfigured', expected: 'off' },
		{ reviewsEnabled: true, requireApproval: 'alwaysRequired', expected: 'alwaysRequired' },
		{ reviewsEnabled: true, requireApproval: 'whenConfigured', expected: 'perEnvironment' },
	] as const)(
		'returns $expected when reviews on is $reviewsEnabled and approval is $requireApproval',
		({ reviewsEnabled, requireApproval, expected }) => {
			expect(toPromotionReviewPolicy({ reviewsEnabled, requireApproval })).toBe(expected);
		},
	);
});
