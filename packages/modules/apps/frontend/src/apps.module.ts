import { defineFrontendModule } from '@n8n/frontend-module-sdk';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useRBACStore } from '@n8n/stores/rbac.store';
import type { NavigationGuard } from 'vue-router';

import { getAppPermissions } from './apps.permissions';
import {
	APP_DETAIL_VIEW,
	APP_IDENTITY_PROVIDERS_SETTINGS_VIEW,
	APPS_LIST_VIEW,
	PROJECT_APPS,
} from './apps.constants';

const AppsListView = async () => await import('./views/AppsListView.vue');
const AppDetailView = async () => await import('./views/AppDetailView.vue');
const AppIdentityProvidersSettingsView = async () =>
	await import('./views/AppIdentityProvidersSettingsView.vue');

function guardProjectRoute(permission: 'canList' | 'canRead'): NavigationGuard {
	return (to) =>
		(typeof to.params.projectId === 'string' &&
			getAppPermissions(to.params.projectId)[permission]) || {
			name: VIEWS.PROJECTS_WORKFLOWS,
			params: { projectId: to.params.projectId },
		};
}

const guardAppDetailRoute: NavigationGuard = (to) => {
	if (typeof to.params.projectId === 'string') {
		if (getAppPermissions(to.params.projectId).canRead) return true;
	}
	return {
		name: VIEWS.PROJECTS_WORKFLOWS,
		params: { projectId: to.params.projectId },
	};
};

export const AppsModule = defineFrontendModule({
	id: 'apps',
	name: 'Apps',
	description: 'Build and manage apps that use n8n as their backend',
	icon: 'layout-template',
	routes: [
		{
			name: APPS_LIST_VIEW,
			path: '/home/apps',
			component: AppsListView,
			meta: { middleware: ['authenticated', 'custom'] },
		},
		{
			name: PROJECT_APPS,
			path: 'apps',
			component: AppsListView,
			meta: { projectRoute: true, middleware: ['authenticated', 'custom'] },
			beforeEnter: guardProjectRoute('canList'),
		},
		{
			name: APP_DETAIL_VIEW,
			path: 'apps/:appId',
			component: AppDetailView,
			meta: { projectRoute: true, middleware: ['authenticated', 'custom'] },
			beforeEnter: guardAppDetailRoute,
		},
		{
			name: APP_IDENTITY_PROVIDERS_SETTINGS_VIEW,
			path: 'app-sign-in',
			component: AppIdentityProvidersSettingsView,
			meta: {
				layout: 'settings',
				middleware: ['authenticated', 'rbac', 'custom'],
				middlewareOptions: { rbac: { scope: 'appIdentityProvider:list' } },
				telemetry: { pageCategory: 'settings' },
			},
		},
	],
	settingsPages: [
		{
			id: 'settings-app-sign-in',
			section: 'security',
			icon: 'key-round',
			get label() {
				return useI18n().baseText('apps.identityProviders.title');
			},
			position: 'top',
			route: { to: { name: APP_IDENTITY_PROVIDERS_SETTINGS_VIEW } },
			preview: true,
			get available() {
				return useRBACStore().hasScope('appIdentityProvider:list');
			},
		},
	],
	projectTabs: {
		overview: [
			{
				label: 'Apps',
				value: APPS_LIST_VIEW,
				preview: true,
				insertAfter: VIEWS.WORKFLOWS,
				to: { name: APPS_LIST_VIEW },
			},
		],
		project: [
			{
				label: 'Apps',
				value: PROJECT_APPS,
				preview: true,
				insertAfter: VIEWS.PROJECTS_WORKFLOWS,
				dynamicRoute: { name: PROJECT_APPS, includeProjectId: true },
				available: (projectId) => projectId !== undefined && getAppPermissions(projectId).canList,
			},
		],
	},
	resources: [{ key: 'app', displayName: 'App' }],
});
