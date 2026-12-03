import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import type { RenderResult } from '@testing-library/vue';
import * as restApiClient from '@n8n/rest-api-client';
import * as securitySettingsApi from '@n8n/rest-api-client/api/security-settings';
import { createComponentRenderer } from '@/__tests__/render';
import { EnterpriseEditionFeature } from '@/app/constants';
import type { Project } from '@/features/collaboration/projects/projects.types';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import { getFormControl, setupWorkflowSettingsTest, workflowSettingsStubs } from './utils';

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
	dynamicCredentials?: boolean;
	redactionPolicy?: 'none' | 'non-manual';
};

// The caller row only exists while the workflow redacts a channel.
type Expected = { production: boolean; manual: boolean; caller?: boolean };

/** Wiring only: the logic behind each value is covered in `useRedactionControls.test.ts`. */
describe('WorkflowSettings redaction controls wiring', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	async function renderRedactionSettings({
		licensed = true,
		dynamicCredentials = false,
		redactionPolicy = 'non-manual',
	}: Setup = {}) {
		const context = setupWorkflowSettingsTest({
			activeModules: ['redaction', 'dynamic-credentials'],
		});
		const { settingsStore, projectsStore, workflowDocumentStore } = context;

		settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = licensed;
		settingsStore.settings.envFeatureFlags = { N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true };
		projectsStore.personalProject = {
			id: 'project-1',
			scopes: ['workflow:enableRedaction', 'workflow:disableRedaction'],
		} as Project;
		vi.mocked(securitySettingsApi.getSecuritySettings).mockResolvedValue({
			redactionEnforcement: { floor: 'off' },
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

	/** The `disabled` state, the label column and the control column of a redaction row. */
	function expectRow(
		rendered: RenderResult,
		testId: string,
		{ disabled, dimsControlColumn }: { disabled: boolean; dimsControlColumn: boolean },
	) {
		const control = getFormControl(rendered, testId);
		const controlColumn = control.closest('.el-col');
		const labelColumn = controlColumn?.previousElementSibling;
		if (!controlColumn || !labelColumn) throw new Error(`No columns found for "${testId}"`);

		expect(control.matches(':disabled')).toBe(disabled);
		expect(labelColumn.className.includes(DIM_CLASS)).toBe(disabled);
		if (dimsControlColumn) expect(controlColumn.className.includes(DIM_CLASS)).toBe(disabled);
		// The switch dims itself, so its control column never carries the class.
		else expect(controlColumn.className).not.toContain(DIM_CLASS);
	}

	it.each<{ case: string; setup: Setup; expected: Expected }>([
		{
			case: 'all enabled',
			setup: {},
			expected: { production: false, manual: false, caller: false },
		},
		{
			case: 'all disabled',
			setup: { licensed: false },
			expected: { production: true, manual: true, caller: true },
		},
		{
			case: 'only production disabled',
			setup: { dynamicCredentials: true },
			expected: { production: true, manual: false, caller: false },
		},
		{
			case: 'only manual disabled',
			setup: { redactionPolicy: 'none' },
			expected: { production: false, manual: true },
		},
	])(
		'binds each control and its dim class to its own value: $case',
		async ({ setup, expected }) => {
			const rendered = await renderRedactionSettings(setup);

			expectRow(rendered, PRODUCTION_SELECT, {
				disabled: expected.production,
				dimsControlColumn: true,
			});
			expectRow(rendered, MANUAL_SELECT, { disabled: expected.manual, dimsControlColumn: true });
			if (expected.caller !== undefined) {
				expectRow(rendered, CALLER_SWITCH, { disabled: expected.caller, dimsControlColumn: false });
			}
		},
	);
});
