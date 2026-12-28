import { defaultSettings } from '@n8n/frontend-test-utils';
import type { Scope } from '@n8n/permissions';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useExecutionLimitsAccess } from './useExecutionLimitsAccess';

const readOnly: Scope[] = ['executionLimit:read'];
const updateOnly: Scope[] = ['executionLimit:update'];
const readAndUpdate: Scope[] = ['executionLimit:read', 'executionLimit:update'];

describe('useExecutionLimitsAccess', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.each([
		{
			reason: 'the module is inactive',
			active: false,
			licensed: true,
			scopes: readAndUpdate,
			canRead: false,
			canUpdate: false,
		},
		{
			reason: 'the feature is unlicensed',
			active: true,
			licensed: false,
			scopes: readAndUpdate,
			canRead: false,
			canUpdate: false,
		},
		{
			reason: 'the user lacks read scope',
			active: true,
			licensed: true,
			scopes: updateOnly,
			canRead: false,
			canUpdate: false,
		},
		{
			reason: 'the user lacks update scope',
			active: true,
			licensed: true,
			scopes: readOnly,
			canRead: true,
			canUpdate: false,
		},
		{
			reason: 'all gates pass',
			active: true,
			licensed: true,
			scopes: readAndUpdate,
			canRead: true,
			canUpdate: true,
		},
	])(
		'returns read=$canRead and update=$canUpdate when $reason',
		({ active, licensed, scopes, canRead, canUpdate }) => {
			const settingsStore = useSettingsStore();
			settingsStore.settings.envFeatureFlags = {
				N8N_ENV_FEAT_EXECUTION_LIMITS_PROJECT_POLICIES: 'true',
			};
			settingsStore.settings.activeModules = active ? ['execution-limits'] : [];
			settingsStore.settings.enterprise = {
				...defaultSettings.enterprise,
				executionLimits: licensed,
			};
			useRBACStore().setGlobalScopes(scopes);

			const {
				canReadExecutionLimits,
				canUpdateExecutionLimits,
				canReadProjectPolicies,
				entryRouteName,
			} = useExecutionLimitsAccess();

			expect(canReadExecutionLimits.value).toBe(canRead);
			expect(canUpdateExecutionLimits.value).toBe(canUpdate);
			expect(canReadProjectPolicies.value).toBe(canRead);
			expect(entryRouteName).toBe('ExecutionLimitsView');
		},
	);

	it.each([
		{ backendFlag: undefined, buildTimeFlag: undefined, access: false },
		{ backendFlag: 'false', buildTimeFlag: 'true', access: false },
		{ backendFlag: '', buildTimeFlag: 'true', access: false },
		{ backendFlag: '1', buildTimeFlag: undefined, access: false },
		{ backendFlag: 'true', buildTimeFlag: 'false', access: true },
		{ backendFlag: undefined, buildTimeFlag: 'true', access: true },
	])(
		'returns project policies access=$access with backend flag "$backendFlag" and build-time flag "$buildTimeFlag"',
		({ backendFlag, buildTimeFlag, access }) => {
			vi.stubEnv('N8N_ENV_FEAT_EXECUTION_LIMITS_PROJECT_POLICIES', buildTimeFlag);
			const settingsStore = useSettingsStore();
			settingsStore.settings.envFeatureFlags = {
				N8N_ENV_FEAT_EXECUTION_LIMITS_PROJECT_POLICIES: backendFlag,
			};
			settingsStore.settings.activeModules = ['execution-limits'];
			settingsStore.settings.enterprise = { ...defaultSettings.enterprise, executionLimits: true };
			useRBACStore().setGlobalScopes(['executionLimit:read']);

			const { canReadExecutionLimits, canReadProjectPolicies } = useExecutionLimitsAccess();

			expect(canReadProjectPolicies.value).toBe(access);
			expect(canReadExecutionLimits.value).toBe(true);
		},
	);
});
