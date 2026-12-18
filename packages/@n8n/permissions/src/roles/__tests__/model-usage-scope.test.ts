import { API_KEY_RESOURCES } from '@/constants.ee';
import { CUSTOM_ROLE_SCOPE_WHITELIST } from '@/roles/custom-role-scopes.ee';
import {
	GLOBAL_ADMIN_SCOPES,
	GLOBAL_CHAT_USER_SCOPES,
	GLOBAL_MEMBER_SCOPES,
	GLOBAL_OWNER_SCOPES,
} from '@/roles/scopes/global-scopes.ee';
import {
	PERSONAL_PROJECT_OWNER_SCOPES,
	PROJECT_CHAT_USER_SCOPES,
	PROJECT_EDITOR_SCOPES,
	PROJECT_VIEWER_SCOPES,
	REGULAR_PROJECT_ADMIN_SCOPES,
} from '@/roles/scopes/project-scopes.ee';
import { scopeInformation } from '@/scope-information';

describe('modelUsage:read', () => {
	it('is granted to instance owners and admins only', () => {
		expect(GLOBAL_OWNER_SCOPES).toContain('modelUsage:read');
		expect(GLOBAL_ADMIN_SCOPES).toContain('modelUsage:read');
		expect(GLOBAL_MEMBER_SCOPES).not.toContain('modelUsage:read');
		expect(GLOBAL_CHAT_USER_SCOPES).not.toContain('modelUsage:read');
	});

	it('is granted to no project role', () => {
		for (const scopes of [
			REGULAR_PROJECT_ADMIN_SCOPES,
			PERSONAL_PROJECT_OWNER_SCOPES,
			PROJECT_EDITOR_SCOPES,
			PROJECT_VIEWER_SCOPES,
			PROJECT_CHAT_USER_SCOPES,
		]) {
			expect(scopes).not.toContain('modelUsage:read');
		}
	});

	it('is not an API key scope or a custom role scope yet', () => {
		expect(API_KEY_RESOURCES).not.toHaveProperty('modelUsage');
		expect(CUSTOM_ROLE_SCOPE_WHITELIST.global.has('modelUsage:read')).toBe(false);
		expect(CUSTOM_ROLE_SCOPE_WHITELIST.project.has('modelUsage:read')).toBe(false);
	});

	it('has a display name and a description', () => {
		expect(scopeInformation['modelUsage:read']).toEqual({
			displayName: expect.any(String),
			description: expect.any(String),
		});
	});
});
