import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import type { RenderResult } from '@testing-library/vue';
import type { Scope } from '@n8n/permissions';
import * as restApiClient from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { EnterpriseEditionFeature } from '@/app/constants';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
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
	getCredentialResolvers: vi.fn(),
	getCredentialResolverTypes: vi.fn().mockResolvedValue([]),
}));

vi.mock('@n8n/rest-api-client/api/security-settings', () => ({
	getSecuritySettings: vi.fn().mockResolvedValue({ redactionEnforcement: { floor: 'off' } }),
	updateSecuritySettings: vi.fn(),
}));

const renderComponent = createComponentRenderer(WorkflowSettingsVue, {
	global: { stubs: workflowSettingsStubs },
});

type SettingsControl = {
	name: string;
	testId: string;
};

const CONTROLS: SettingsControl[] = [
	{ name: 'engine type', testId: 'workflow-settings-engine-type-select' },
	{ name: 'execution logic', testId: 'workflow-settings-execution-order' },
	{ name: 'error workflow', testId: 'workflow-settings-error-workflow' },
	{ name: 'credential resolver', testId: 'workflow-settings-credential-resolver' },
	{ name: 'caller policy', testId: 'workflow-caller-policy-select' },
	{ name: 'caller workflow IDs', testId: 'workflow-caller-policy-workflow-ids' },
	{ name: 'timezone', testId: 'workflow-settings-timezone' },
	{ name: 'save failed executions', testId: 'workflow-settings-save-failed-executions' },
	{ name: 'save successful executions', testId: 'workflow-settings-save-success-executions' },
	{ name: 'save manual executions', testId: 'workflow-settings-save-manual-executions' },
	{ name: 'save execution progress', testId: 'workflow-settings-save-execution-progress' },
	{ name: 'redact production data', testId: 'workflow-settings-redact-production-select' },
	{ name: 'redact manual data', testId: 'workflow-settings-redact-manual-select' },
	{ name: 'redact caller executions', testId: 'workflow-settings-redact-caller-executions' },
	{ name: 'timeout switch', testId: 'workflow-settings-timeout-workflow' },
	{ name: 'timeout hours', testId: 'workflow-settings-timeout-hours' },
	{ name: 'timeout minutes', testId: 'workflow-settings-timeout-minutes' },
	{ name: 'timeout seconds', testId: 'workflow-settings-timeout-seconds' },
	{ name: 'available in MCP', testId: 'workflow-settings-available-in-mcp' },
	{ name: 'time saved mode', testId: 'workflow-settings-time-saved-mode' },
	{ name: 'time saved minutes', testId: 'workflow-settings-time-saved-per-execution' },
];

describe('WorkflowSettings read-only states', () => {
	let context: WorkflowSettingsTestContext;

	afterEach(() => {
		vi.clearAllMocks();
	});

	/** Shows every row: all licenses and modules are on and each conditional row has a value. */
	function setupAllRows(scopes: Scope[]) {
		context = setupWorkflowSettingsTest({
			activeModules: ['engine-v2', 'mcp', 'redaction', 'dynamic-credentials'],
			scopes,
		});
		const { settingsStore, projectsStore, workflowDocumentStore } = context;

		settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = true;
		settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
		settingsStore.settings.envFeatureFlags = { N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true };
		settingsStore.moduleSettings = {
			mcp: {
				mcpAccessEnabled: true,
				mcpManagedByEnv: false,
				autoExposeNewWorkflows: false,
				preferencesEnabled: false,
				skillsEnabled: false,
			},
		};

		const rbacStore = useRBACStore();
		rbacStore.addGlobalScope('credentialResolver:list');
		vi.mocked(restApiClient.getCredentialResolvers).mockResolvedValue([]);

		// The redaction rows also need the project scopes, so that only the state under test
		// can disable them.
		projectsStore.personalProject = {
			id: 'project-1',
			scopes: ['workflow:enableRedaction', 'workflow:disableRedaction'],
		} as Project;

		workflowDocumentStore.setSettings({
			executionOrder: 'v1',
			callerPolicy: 'workflowsFromAList',
			callerIds: 'abc',
			executionTimeout: 60,
			redactionPolicy: 'all',
			timeSavedMode: 'fixed',
		});
	}

	async function renderSettings() {
		const rendered = renderComponent({ pinia: context.pinia });
		await flushPromises();
		return rendered;
	}

	function getSaveButton(rendered: RenderResult) {
		return rendered.getByRole('button', { name: 'Save' });
	}

	// Each test renders the modal one time and checks every control, because a render is slow.
	// The control name in each assertion shows which control failed.
	function expectControls(
		rendered: RenderResult,
		controls: SettingsControl[],
		state: 'enabled' | 'disabled',
	) {
		for (const { name, testId } of controls) {
			const control = getFormControl(rendered, testId);

			const isRekaTrigger =
				control.getAttribute('role') === 'combobox' && !(control instanceof HTMLInputElement);
			if (isRekaTrigger) {
				if (state === 'enabled') expect(control, name).not.toHaveAttribute('data-disabled');
				else expect(control, name).toHaveAttribute('data-disabled');
				continue;
			}
			if (state === 'enabled') {
				expect(control, name).toBeEnabled();
			} else {
				expect(control, name).toBeDisabled();
			}
		}
	}

	describe('a user who can update the workflow', () => {
		it('can change each control and save', async () => {
			setupAllRows(['workflow:update']);

			const rendered = await renderSettings();

			expectControls(rendered, CONTROLS, 'enabled');
			expect(getSaveButton(rendered)).toBeEnabled();
		});
	});

	describe.each([
		{
			state: 'a protected source-control branch',
			apply: () => {
				context.sourceControlStore.preferences.branchReadOnly = true;
			},
		},
		{
			state: 'a workflow that another user edits',
			apply: () => {
				mockedStore(useCollaborationStore).shouldBeReadOnly = true;
			},
		},
	])('$state', ({ apply }) => {
		it('locks each control and Save', async () => {
			setupAllRows(['workflow:update']);
			apply();

			const rendered = await renderSettings();

			expectControls(rendered, CONTROLS, 'disabled');
			expect(getSaveButton(rendered)).toBeDisabled();
		});
	});

	describe('a user who cannot update the workflow', () => {
		it('locks each control, including the redaction controls, and Save', async () => {
			setupAllRows(['workflow:read']);

			const rendered = await renderSettings();

			expectControls(rendered, CONTROLS, 'disabled');
			expect(getSaveButton(rendered)).toBeDisabled();
		});

		// The lock icon means a redaction policy or a redaction permission, not a read-only workflow.
		it('shows no lock icon on the redaction rows', async () => {
			setupAllRows(['workflow:read']);

			const rendered = await renderSettings();

			expect(rendered.baseElement.querySelector('[data-icon="lock"]')).toBeNull();
		});
	});
});
