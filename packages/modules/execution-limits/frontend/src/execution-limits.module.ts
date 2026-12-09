import { VIEWS } from '@n8n/frontend-constants/views';
import { defineFrontendModule } from '@n8n/frontend-module-sdk';
import type { NavigationGuard } from 'vue-router';
import {
	EXECUTION_LIMITS_MODULE_ID,
	EXECUTION_LIMITS_READ_SCOPE,
	EXECUTION_LIMITS_VIEW,
} from './execution-limits.constants';
import { isExecutionLimitsSettingsFlagEnabled } from './execution-limits.flag';

const ExecutionLimitsView = async () => await import('./views/ExecutionLimitsView.vue');

const guardExecutionLimitsRoute: NavigationGuard = () =>
	isExecutionLimitsSettingsFlagEnabled() || { name: VIEWS.HOMEPAGE };

export const ExecutionLimitsModule = defineFrontendModule({
	id: EXECUTION_LIMITS_MODULE_ID,
	name: 'Execution Limits',
	description: 'Manage workflow execution limit policies for the instance and projects',
	icon: 'gauge',
	routes: [
		{
			path: 'security/execution-limits',
			name: EXECUTION_LIMITS_VIEW,
			component: ExecutionLimitsView,
			meta: {
				layout: 'settings',
				// Check the module and license separately because the module can run without a license.
				middleware: ['authenticated', 'enterprise', 'rbac', 'custom'],
				middlewareOptions: {
					enterprise: { feature: 'executionLimits' },
					rbac: { scope: EXECUTION_LIMITS_READ_SCOPE },
				},
				telemetry: {
					pageCategory: 'settings',
					getProperties() {
						return { feature: 'execution-limits' };
					},
				},
			},
			beforeEnter: guardExecutionLimitsRoute,
		},
	],
});
