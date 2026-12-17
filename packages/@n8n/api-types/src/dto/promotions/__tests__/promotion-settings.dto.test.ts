import { toPromotionReviewPolicy } from '../promotion-settings.dto';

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
