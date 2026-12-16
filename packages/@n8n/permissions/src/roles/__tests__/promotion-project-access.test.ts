import {
	getPromotionScopesOfProjectRoles,
	type PromotionProjectAccessSettings,
} from '@/roles/promotion-project-access.ee';

const instanceAdminsOnly: PromotionProjectAccessSettings = {
	whoCanPromote: 'instanceAdmins',
	whoCanApprove: 'instanceAdmins',
	whoCanApply: 'instanceAdmins',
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
			name: 'approve by project admins and editors gives both approveReviews',
			access: { whoCanApprove: 'projectAdminsAndEditors' },
			admin: ['promotions:approveReviews'],
			editor: ['promotions:approveReviews'],
		},
		{
			name: 'promote and apply settings give no scope, the roles hold them statically',
			access: { whoCanPromote: 'projectAdminsAndEditors', whoCanApply: 'projectAdminsAndEditors' },
			admin: [],
			editor: [],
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
