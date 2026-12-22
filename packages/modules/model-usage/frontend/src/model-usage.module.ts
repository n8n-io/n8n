import { VIEWS } from '@n8n/frontend-constants/views';
import { defineFrontendModule } from '@n8n/frontend-module-sdk';
import { i18n } from '@n8n/i18n';
import type { NavigationGuard } from 'vue-router';

import { canViewModelUsage, isModelUsageEnabled } from './model-usage.access';
import {
	MODEL_USAGE_MODULE_ID,
	MODEL_USAGE_READ_SCOPE,
	MODEL_USAGE_VIEW,
} from './model-usage.constants';

/**
 * Keep this file import-light. Do not import a component, a store or an API
 * client of this module statically, directly or through another file. That
 * includes `./index`, which exports the store. Views load lazily
 * (`const View = async () => await import('./views/X.vue')`), and stores and
 * `i18n` are called inside getters, route guards or handlers, never at module
 * scope. The SDK, types, this module's constants and permission checks, and
 * packages that the shell loads at boot are correct imports, when they also
 * obey this rule.
 */
const ModelUsageView = async () => await import('./views/ModelUsageView.vue');

/** The scope check is the `rbac` middleware. This guard adds the module settings. */
const guardModelUsageRoute: NavigationGuard = () =>
	isModelUsageEnabled() || { name: VIEWS.SETTINGS };

export const ModelUsageModule = defineFrontendModule({
	// Must match the backend module id: both gate off `/rest/module-settings`.
	id: MODEL_USAGE_MODULE_ID,
	name: 'AI usage',
	description: 'Shows the AI model calls of the instance, with their tokens and estimated cost',
	icon: 'circle-dollar-sign',
	routes: [
		{
			path: 'model-usage',
			name: MODEL_USAGE_VIEW,
			component: ModelUsageView,
			meta: {
				layout: 'settings',
				middleware: ['authenticated', 'rbac', 'custom'],
				middlewareOptions: { rbac: { scope: MODEL_USAGE_READ_SCOPE } },
				telemetry: { pageCategory: 'settings' },
			},
			beforeEnter: guardModelUsageRoute,
		},
	],
	settingsPages: [
		{
			id: 'settings-model-usage',
			// Last in the AI section, after Chat (70).
			section: 'ai',
			order: 80,
			icon: 'circle-dollar-sign',
			get label() {
				return i18n.baseText('settings.modelUsage');
			},
			position: 'top',
			preview: true,
			route: { to: { name: MODEL_USAGE_VIEW } },
			get available() {
				return canViewModelUsage();
			},
		},
	],
});
