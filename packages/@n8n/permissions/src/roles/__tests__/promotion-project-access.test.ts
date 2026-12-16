import {
	getPromotionScopesOfProjectRoles,
	PROMOTION_PROJECT_SCOPES,
	type PromotionProjectAccessSettings,
} from '@/roles/promotion-project-access.ee';
import {
	PROJECT_EDITOR_SCOPES,
	REGULAR_PROJECT_ADMIN_SCOPES,
} from '@/roles/scopes/project-scopes.ee';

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
			name: 'approve by project admins and editors gives admins and editors approveReviews',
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

describe('PROMOTION_PROJECT_SCOPES', () => {
	// The runtime sync removes these scopes from the stored roles when a setting no longer grants
	// them. A scope that a static role array holds too would be lost until the next restart.
	it.each([
		['project admin', REGULAR_PROJECT_ADMIN_SCOPES],
		['project editor', PROJECT_EDITOR_SCOPES],
	])('does not overlap the static scopes of the %s', (_name, scopes) => {
		expect(PROMOTION_PROJECT_SCOPES.filter((scope) => scopes.includes(scope))).toEqual([]);
	});
});
