import { PROJECT_CUSTOM_ROLE_SCOPES } from '@/roles/custom-role-scopes.ee';
import {
	PERSONAL_PROJECT_OWNER_SCOPES,
	PROJECT_CHAT_USER_SCOPES,
	PROJECT_EDITOR_SCOPES,
	PROJECT_VIEWER_SCOPES,
	REGULAR_PROJECT_ADMIN_SCOPES,
} from '@/roles/scopes/project-scopes.ee';
import type { Scope } from '@/types.ee';

const DEFAULT_SCOPES: Scope[] = [
	'promotions:promote',
	'promotions:apply',
	'promotions:readReviews',
];

describe('promotion scopes of the project roles', () => {
	it.each([
		['project admin', REGULAR_PROJECT_ADMIN_SCOPES],
		['project editor', PROJECT_EDITOR_SCOPES],
	])('gives the %s promote, apply and readReviews, but not approveReviews', (_name, scopes) => {
		expect(scopes).toEqual(expect.arrayContaining(DEFAULT_SCOPES));
		expect(scopes).not.toContain('promotions:approveReviews');
	});

	it.each([
		['project viewer', PROJECT_VIEWER_SCOPES],
		['personal project owner', PERSONAL_PROJECT_OWNER_SCOPES],
		['project chat user', PROJECT_CHAT_USER_SCOPES],
	])('gives the %s no promotion scope', (_name, scopes) => {
		expect(scopes.filter((scope) => scope.startsWith('promotions:'))).toEqual([]);
	});

	it('lets a custom project role hold all four promotion scopes', () => {
		for (const scope of [...DEFAULT_SCOPES, 'promotions:approveReviews']) {
			expect(PROJECT_CUSTOM_ROLE_SCOPES.has(scope)).toBe(true);
		}
	});
});
