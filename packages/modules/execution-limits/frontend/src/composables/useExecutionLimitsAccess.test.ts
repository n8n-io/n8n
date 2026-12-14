import { defaultSettings } from '@n8n/frontend-test-utils';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useExecutionLimitsAccess } from './useExecutionLimitsAccess';

describe('useExecutionLimitsAccess', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.each([
		{ reason: 'the module is inactive', active: false, licensed: true, scope: true, access: false },
		{
			reason: 'the feature is unlicensed',
			active: true,
			licensed: false,
			scope: true,
			access: false,
		},
		{
			reason: 'the user lacks read scope',
			active: true,
			licensed: true,
			scope: false,
			access: false,
		},
		{ reason: 'all gates pass', active: true, licensed: true, scope: true, access: true },
	])('returns access=$access when $reason', ({ active, licensed, scope, access }) => {
		const settingsStore = useSettingsStore();
		settingsStore.settings.envFeatureFlags = { N8N_ENV_FEAT_EXECUTION_LIMITS_SETTINGS: 'true' };
		settingsStore.settings.activeModules = active ? ['execution-limits'] : [];
		settingsStore.settings.enterprise = {
			...defaultSettings.enterprise,
			executionLimits: licensed,
		};
		useRBACStore().setGlobalScopes(scope ? ['executionLimit:read'] : []);

		const { canReadExecutionLimits, entryRouteName } = useExecutionLimitsAccess();

		expect(canReadExecutionLimits.value).toBe(access);
		expect(entryRouteName).toBe('ExecutionLimitsView');
	});

	it.each([
		{ backendFlag: undefined, buildTimeFlag: undefined, access: false },
		{ backendFlag: 'false', buildTimeFlag: 'true', access: false },
		{ backendFlag: '', buildTimeFlag: 'true', access: false },
		{ backendFlag: 'true', buildTimeFlag: 'false', access: true },
		{ backendFlag: undefined, buildTimeFlag: 'true', access: true },
	])(
		'returns access=$access with backend flag "$backendFlag" and build-time flag "$buildTimeFlag"',
		({ backendFlag, buildTimeFlag, access }) => {
			vi.stubEnv('N8N_ENV_FEAT_EXECUTION_LIMITS_SETTINGS', buildTimeFlag);
			const settingsStore = useSettingsStore();
			settingsStore.settings.envFeatureFlags = {
				N8N_ENV_FEAT_EXECUTION_LIMITS_SETTINGS: backendFlag,
			};
			settingsStore.settings.activeModules = ['execution-limits'];
			settingsStore.settings.enterprise = { ...defaultSettings.enterprise, executionLimits: true };
			useRBACStore().setGlobalScopes(['executionLimit:read']);

			const { canReadExecutionLimits } = useExecutionLimitsAccess();

			expect(canReadExecutionLimits.value).toBe(access);
		},
	);
});
