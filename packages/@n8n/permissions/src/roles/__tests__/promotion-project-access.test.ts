import {
	getPromotionScopesOfProjectRoles,
	PROMOTION_PROJECT_ACCESS_SETTING_KEYS,
	readPromotionProjectAccess,
	type PromotionProjectAccessSettings,
} from '@/roles/promotion-project-access.ee';

const instanceAdminsOnly: PromotionProjectAccessSettings = {
	whoCanApprove: 'instanceAdmins',
};

describe('getPromotionScopesOfProjectRoles', () => {
	it.each([
		{
			name: 'instance admins only gives project roles nothing',
			access: {},
			admin: [],
			editor: [],
		},
		{
			name: 'approve by project admins gives admins approveReviews, editors nothing',
			access: { whoCanApprove: 'projectAdmins' },
			admin: ['promotions:approveReviews'],
			editor: [],
		},
		{
			name: 'approve by project admins and editors gives admins and editors approveReviews',
			access: { whoCanApprove: 'projectAdminsAndEditors' },
			admin: ['promotions:approveReviews'],
			editor: ['promotions:approveReviews'],
		},
	] satisfies Array<{
		name: string;
		access: Partial<PromotionProjectAccessSettings>;
		admin: string[];
		editor: string[];
	}>)('$name', ({ access, admin, editor }) => {
		expect(getPromotionScopesOfProjectRoles({ ...instanceAdminsOnly, ...access })).toEqual({
			'project:admin': admin,
			'project:editor': editor,
		});
	});
});

describe('readPromotionProjectAccess', () => {
	it('reads only the approve setting and ignores the removed promote and apply rows', () => {
		expect(
			readPromotionProjectAccess([
				{ key: 'promotions.whoCanPromote', value: 'projectAdminsAndEditors' },
				{ key: 'promotions.whoCanApply', value: 'projectAdminsAndEditors' },
				{ key: PROMOTION_PROJECT_ACCESS_SETTING_KEYS.whoCanApprove, value: 'projectAdmins' },
			]),
		).toEqual({ whoCanApprove: 'projectAdmins' });
	});
});
