import { createRouter, createWebHistory } from 'vue-router';

import { useAuth } from '@/composables/useAuth';
import { safeRedirect } from '@/utils/redirect';

declare module 'vue-router' {
	interface RouteMeta {
		/** The page is open without a session. */
		public?: boolean;
		/** The page needs a session, but shows without the sidebar. */
		focused?: boolean;
	}
}

export const router = createRouter({
	history: createWebHistory('/'),
	routes: [
		{ path: '/', redirect: '/agent' },
		{
			path: '/signin',
			name: 'signin',
			component: async () => await import('@/views/AuthView.vue'),
			meta: { public: true },
		},
		{
			path: '/agent',
			name: 'agent',
			component: async () => await import('@/views/AgentView.vue'),
		},
		{
			path: '/registries',
			name: 'registries',
			component: async () => await import('@/views/RegistriesView.vue'),
		},
		{
			path: '/catalog',
			name: 'catalog',
			component: async () => await import('@/views/CatalogView.vue'),
		},
		{
			path: '/catalog/:slug',
			name: 'integration',
			component: async () => await import('@/views/IntegrationView.vue'),
			props: true,
		},
		{
			path: '/connections',
			name: 'connections',
			component: async () => await import('@/views/ConnectionsView.vue'),
		},
		{
			path: '/n8n-instances',
			name: 'n8n-instances',
			component: async () => await import('@/views/N8nInstancesView.vue'),
		},
		{
			path: '/activity',
			name: 'activity',
			component: async () => await import('@/views/ActivityView.vue'),
		},
		{
			path: '/connect/:code',
			name: 'connect-link',
			component: async () => await import('@/views/ConnectLinkView.vue'),
			props: true,
			meta: { focused: true },
		},
		{
			path: '/oauth/approve',
			name: 'oauth-approve',
			component: async () => await import('@/views/OAuthApproveView.vue'),
			props: (route) => ({
				requestId: typeof route.query.request === 'string' ? route.query.request : '',
			}),
			meta: { focused: true },
		},
		{ path: '/:pathMatch(.*)*', redirect: '/agent' },
	],
});

router.beforeEach(async (to) => {
	const auth = useAuth();
	try {
		await auth.loadStatus();
	} catch {
		// The server is not reachable. The sign-in page shows the error.
		return to.meta.public ? true : { name: 'signin', query: { redirect: to.fullPath } };
	}

	if (!auth.user.value && !to.meta.public) {
		return { name: 'signin', query: { redirect: to.fullPath } };
	}
	if (auth.user.value && to.name === 'signin') return safeRedirect(to.query.redirect);
	return true;
});
