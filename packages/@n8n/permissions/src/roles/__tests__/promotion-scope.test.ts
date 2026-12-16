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
const ALL_PROMOTION_SCOPES: Scope[] = [...DEFAULT_SCOPES, 'promotions:approveReviews'];

const promotionScopesOf = (scopes: Scope[]) =>
	scopes.filter((scope) => scope.startsWith('promotions:')).sort();

describe('promotion scopes of the project roles', () => {
	it.each([
		['project admin', REGULAR_PROJECT_ADMIN_SCOPES],
		['project editor', PROJECT_EDITOR_SCOPES],
	])('gives the %s exactly promote, apply and readReviews', (_name, scopes) => {
		expect(promotionScopesOf(scopes)).toEqual([...DEFAULT_SCOPES].sort());
	});

	it.each([
		['project viewer', PROJECT_VIEWER_SCOPES],
		['personal project owner', PERSONAL_PROJECT_OWNER_SCOPES],
		['project chat user', PROJECT_CHAT_USER_SCOPES],
	])('gives the %s no promotion scope', (_name, scopes) => {
		expect(promotionScopesOf(scopes)).toEqual([]);
	});

	it('lets a custom project role hold all four promotion scopes', () => {
		for (const scope of ALL_PROMOTION_SCOPES) {
			expect(PROJECT_CUSTOM_ROLE_SCOPES.has(scope)).toBe(true);
		}
	});
});
