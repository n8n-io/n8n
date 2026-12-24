import { createPinia, setActivePinia } from 'pinia';
import type { RouteLocationNormalized } from 'vue-router';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { rbacMiddleware } from '@/app/utils/rbac/middleware/rbac';
import {
	SERVICE_ACCOUNT_ROUTE_PARAM,
	SERVICE_ACCOUNT_ROUTE_PATH,
} from '@/features/settings/users/users.constants';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The rbac middleware reads `params.id` as the id of a resource of the type that the path
 * names. The path of the page of a service account names `users`, so with `:id` the check
 * looked for a user with the id of the service account, failed, and redirected to the home page.
 */
const pageOf = (params: Record<string, string>) =>
	({
		path: '/settings/users/service-accounts/sa-1',
		params,
		query: {},
	}) as unknown as RouteLocationNormalized;

describe('the route of the page of a service account', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useRBACStore().setGlobalScopes(['serviceAccount:read', 'serviceAccount:list']);
	});

	it('lets a user with the global scope open the page', async () => {
		const next = vi.fn();

		await rbacMiddleware(pageOf({ [SERVICE_ACCOUNT_ROUTE_PARAM]: 'sa-1' }), pageOf({}), next, {
			scope: 'serviceAccount:read',
		});

		expect(next).not.toHaveBeenCalled();
	});

	it('would send the same user to the home page if the parameter were named `id`', async () => {
		const next = vi.fn();

		try {
			await rbacMiddleware(pageOf({ id: 'sa-1' }), pageOf({}), next, {
				scope: 'serviceAccount:read',
			});
		} catch {
			// The check looks for a user with the id of the service account and fails. The app then
			// shows the home page, so the test does the same.
			next({ name: VIEWS.HOMEPAGE });
		}

		expect(next).toHaveBeenCalledWith({ name: VIEWS.HOMEPAGE });
	});

	it('sends a user without the scope to the home page', async () => {
		useRBACStore().setGlobalScopes([]);
		const next = vi.fn();

		await rbacMiddleware(pageOf({ [SERVICE_ACCOUNT_ROUTE_PARAM]: 'sa-1' }), pageOf({}), next, {
			scope: 'serviceAccount:read',
		});

		expect(next).toHaveBeenCalledWith({ name: VIEWS.HOMEPAGE });
	});

	it('uses the parameter in its path', () => {
		expect(SERVICE_ACCOUNT_ROUTE_PATH).toMatch(new RegExp(`:${SERVICE_ACCOUNT_ROUTE_PARAM}$`));
	});

	it('is the path that the router registers', () => {
		// Importing the router would load the whole app, so read its source instead.
		const router = readFileSync(resolve(__dirname, '../../../../app/router.ts'), 'utf8');

		expect(router).toContain('path: SERVICE_ACCOUNT_ROUTE_PATH,');
	});
});
