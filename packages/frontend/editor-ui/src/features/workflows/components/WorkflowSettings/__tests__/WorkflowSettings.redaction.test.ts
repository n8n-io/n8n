import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import type { RenderResult } from '@testing-library/vue';
import type { RedactionFloor } from '@n8n/api-types';
import type { Scope } from '@n8n/permissions';
import * as restApiClient from '@n8n/rest-api-client';
import * as securitySettingsApi from '@n8n/rest-api-client/api/security-settings';
import { createComponentRenderer } from '@/__tests__/render';
import { EnterpriseEditionFeature } from '@/app/constants';
import type { Project } from '@/features/collaboration/projects/projects.types';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import {
	getFormControl,
	setupWorkflowSettingsTest,
	workflowSettingsStubs,
	type WorkflowSettingsTestContext,
} from './utils';

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: vi.fn(), showError: vi.fn() }),
}));

vi.mock('vue-router', async () => ({
	useRouter: vi.fn(),
	useRoute: () => reactive({ params: {}, query: {} }),
	RouterLink: { template: '<a><slot /></a>' },
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof restApiClient>()),
	getCredentialResolvers: vi.fn().mockResolvedValue([]),
	getCredentialResolverTypes: vi.fn().mockResolvedValue([]),
}));

vi.mock('@n8n/rest-api-client/api/security-settings', () => ({
	getSecuritySettings: vi.fn(),
	updateSecuritySettings: vi.fn(),
}));

const renderComponent = createComponentRenderer(WorkflowSettingsVue, {
	global: { stubs: workflowSettingsStubs },
});

const PRODUCTION_SELECT = 'workflow-settings-redact-production-select';
const MANUAL_SELECT = 'workflow-settings-redact-manual-select';
const CALLER_SWITCH = 'workflow-settings-redact-caller-executions';
const DIM_CLASS = 'setting-name--disabled';

type Setup = {
	licensed?: boolean;
	workflowScopes?: Scope[];
	projectScopes?: Scope[];
	floor?: RedactionFloor;
	branchReadOnly?: boolean;
	dynamicCredentials?: boolean;
	redactionPolicy?: 'none' | 'non-manual';
};

describe('WorkflowSettings redaction controls', () => {
	let context: WorkflowSettingsTestContext;

	afterEach(() => {
		vi.clearAllMocks();
	});

	/** By default a licensed user with every scope and a workflow that redacts production data. */
	async function renderRedactionSettings({
		licensed = true,
		workflowScopes = ['workflow:update'],
		projectScopes = ['workflow:enableRedaction', 'workflow:disableRedaction'],
		floor = 'off',
		branchReadOnly = false,
		dynamicCredentials = false,
		redactionPolicy = 'non-manual',
	}: Setup = {}) {
		context = setupWorkflowSettingsTest({
			activeModules: ['redaction', 'dynamic-credentials'],
			scopes: workflowScopes,
		});
		const { settingsStore, projectsStore, sourceControlStore, workflowDocumentStore } = context;

		settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = licensed;
		settingsStore.settings.envFeatureFlags = { N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true };
		sourceControlStore.preferences.branchReadOnly = branchReadOnly;
		projectsStore.personalProject = { id: 'project-1', scopes: projectScopes } as Project;
		vi.mocked(securitySettingsApi.getSecuritySettings).mockResolvedValue({
			redactionEnforcement: { floor },
		} as Awaited<ReturnType<typeof securitySettingsApi.getSecuritySettings>>);

		workflowDocumentStore.setSettings({
			executionOrder: 'v1',
			redactionPolicy,
			...(dynamicCredentials && { credentialResolverId: 'resolver-1' }),
		});

		const rendered = renderComponent({ pinia: context.pinia });
		await flushPromises();
		return rendered;
	}

	/** The column of the row around the control, and the label column before it. */
	function getColumns(rendered: RenderResult, testId: string) {
		const control = getFormControl(rendered, testId);
		const controlColumn = control.closest('.el-col');
		const labelColumn = controlColumn?.previousElementSibling;
		if (!controlColumn || !labelColumn) throw new Error(`No columns found for "${testId}"`);
		return { control, controlColumn, labelColumn };
	}

	function expectDisabledLook(
		rendered: RenderResult,
		testId: string,
		{ disabled, dimsControlColumn }: { disabled: boolean; dimsControlColumn: boolean },
	) {
		const { control, controlColumn, labelColumn } = getColumns(rendered, testId);

		if (disabled) {
			expect(control, `${testId} is disabled`).toBeDisabled();
			expect(labelColumn.className, `${testId} label is dimmed`).toContain(DIM_CLASS);
			if (dimsControlColumn) {
				expect(controlColumn.className, `${testId} control is dimmed`).toContain(DIM_CLASS);
			}
		} else {
			expect(control, `${testId} is enabled`).toBeEnabled();
			expect(labelColumn.className, `${testId} label is not dimmed`).not.toContain(DIM_CLASS);
			expect(controlColumn.className, `${testId} control is not dimmed`).not.toContain(DIM_CLASS);
		}
	}

	type Expected = { production: boolean; manual: boolean; caller?: boolean };

	function expectRedactionControls(rendered: RenderResult, expected: Expected) {
		expectDisabledLook(rendered, PRODUCTION_SELECT, {
			disabled: expected.production,
			dimsControlColumn: true,
		});
		expectDisabledLook(rendered, MANUAL_SELECT, {
			disabled: expected.manual,
			dimsControlColumn: true,
		});
		if (expected.caller !== undefined) {
			// The switch dims itself, so only the label column follows.
			expectDisabledLook(rendered, CALLER_SWITCH, {
				disabled: expected.caller,
				dimsControlColumn: false,
			});
		}
	}

	it.each<{ reason: string; setup: Setup; expected: Expected }>([
		{
			reason: 'there is no license',
			setup: { licensed: false },
			expected: { production: true, manual: true, caller: true },
		},
		{
			reason: 'the environment is read-only',
			setup: { branchReadOnly: true },
			expected: { production: true, manual: true, caller: true },
		},
		{
			reason: 'the user cannot update the workflow',
			setup: { workflowScopes: ['workflow:read'] },
			expected: { production: true, manual: true, caller: true },
		},
		{
			reason: 'the user lacks the redaction permission',
			setup: { projectScopes: [] },
			expected: { production: true, manual: true, caller: true },
		},
		{
			reason: 'the instance floor locks production data',
			setup: { floor: 'production' },
			expected: { production: true, manual: false, caller: false },
		},
		{
			reason: 'the instance floor locks all data',
			setup: { floor: 'all' },
			expected: { production: true, manual: true, caller: false },
		},
		{
			reason: 'the workflow uses dynamic credentials',
			setup: { dynamicCredentials: true },
			expected: { production: true, manual: false, caller: false },
		},
		{
			reason: 'production data is not redacted',
			setup: { redactionPolicy: 'none' },
			expected: { production: false, manual: true },
		},
		{
			reason: 'nothing locks them',
			setup: {},
			expected: { production: false, manual: false, caller: false },
		},
	])('shows the disabled state exactly when $reason', async ({ setup, expected }) => {
		const rendered = await renderRedactionSettings(setup);

		expectRedactionControls(rendered, expected);
	});
});
