import { defineFrontendModule } from '@n8n/frontend-module-sdk';
import type { RouteMeta } from 'vue-router';
import { useExecutionLimitsAccess } from './composables/useExecutionLimitsAccess';
import {
	EXECUTION_LIMITS_INSTANCE_VIEW,
	EXECUTION_LIMITS_MODULE_ID,
	EXECUTION_LIMITS_POLICY_VIEW,
	EXECUTION_LIMITS_READ_SCOPE,
	EXECUTION_LIMITS_VIEW,
} from './execution-limits.constants';

const ExecutionLimitsView = async () => await import('./views/ExecutionLimitsView.vue');
const InstancePolicyView = async () => await import('./instance/InstancePolicyView.vue');
const LimitPolicyView = async () => await import('./policies/LimitPolicyView.vue');

const executionLimitsPageMeta = {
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
} satisfies RouteMeta;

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
			meta: executionLimitsPageMeta,
		},
		{
			path: 'security/execution-limits/instance',
			name: EXECUTION_LIMITS_INSTANCE_VIEW,
			component: InstancePolicyView,
			meta: executionLimitsPageMeta,
		},
		{
			path: 'security/execution-limits/policies/:policyId',
			name: EXECUTION_LIMITS_POLICY_VIEW,
			component: LimitPolicyView,
			meta: executionLimitsPageMeta,
			beforeEnter: () =>
				useExecutionLimitsAccess().canReadProjectPolicies.value || { name: EXECUTION_LIMITS_VIEW },
		},
	],
});
