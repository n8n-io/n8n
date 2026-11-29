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
	/** True when the control ignores a missing `workflow:update` scope. */
	ignoresUpdatePermission?: boolean;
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
	{
		name: 'redact production data',
		testId: 'workflow-settings-redact-production-select',
		ignoresUpdatePermission: true,
	},
	{
		name: 'redact manual data',
		testId: 'workflow-settings-redact-manual-select',
		ignoresUpdatePermission: true,
	},
	{
		name: 'redact caller executions',
		testId: 'workflow-settings-redact-caller-executions',
		ignoresUpdatePermission: true,
	},
	{ name: 'timeout switch', testId: 'workflow-settings-timeout-workflow' },
	{ name: 'timeout hours', testId: 'workflow-settings-timeout-hours' },
	{ name: 'timeout minutes', testId: 'workflow-settings-timeout-minutes' },
	{ name: 'timeout seconds', testId: 'workflow-settings-timeout-seconds' },
	{ name: 'available in MCP', testId: 'workflow-settings-available-in-mcp' },
	{ name: 'time saved mode', testId: 'workflow-settings-time-saved-mode' },
	{ name: 'time saved minutes', testId: 'workflow-settings-time-saved-per-execution' },
];

const FORM_CONTROL_SELECTOR = 'input, button, [role="combobox"]';

/** The element that takes the `disabled` state: the tagged element or the field inside it. */
function getFormControl(rendered: RenderResult, testId: string): Element {
	const tagged = rendered.getAllByTestId(testId);
	for (const element of tagged) {
		if (element.matches(FORM_CONTROL_SELECTOR)) return element;
	}
	for (const element of tagged) {
		const inner = element.querySelector(FORM_CONTROL_SELECTOR);
		if (inner) return inner;
	}
	throw new Error(`No form control found for "${testId}"`);
}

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

	describe('a user who can update the workflow', () => {
		it.each(CONTROLS)('can change $name', async ({ testId }) => {
			setupAllRows(['workflow:update']);

			const rendered = await renderSettings();

			expect(getFormControl(rendered, testId)).toBeEnabled();
		});

		it('can save', async () => {
			setupAllRows(['workflow:update']);

			const rendered = await renderSettings();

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
		it.each(CONTROLS)('locks $name', async ({ testId }) => {
			setupAllRows(['workflow:update']);
			apply();

			const rendered = await renderSettings();

			expect(getFormControl(rendered, testId)).toBeDisabled();
		});

		it('locks Save', async () => {
			setupAllRows(['workflow:update']);
			apply();

			const rendered = await renderSettings();

			expect(getSaveButton(rendered)).toBeDisabled();
		});
	});

	describe('a user who cannot update the workflow', () => {
		it.each(CONTROLS.filter((control) => !control.ignoresUpdatePermission))(
			'locks $name',
			async ({ testId }) => {
				setupAllRows(['workflow:read']);

				const rendered = await renderSettings();

				expect(getFormControl(rendered, testId)).toBeDisabled();
			},
		);

		// Current behaviour, not the wanted one: the redaction controls only look at the
		// project redaction scopes. Only the locked Save button stops the change.
		it.each(CONTROLS.filter((control) => control.ignoresUpdatePermission))(
			'does not lock $name',
			async ({ testId }) => {
				setupAllRows(['workflow:read']);

				const rendered = await renderSettings();

				expect(getFormControl(rendered, testId)).toBeEnabled();
			},
		);

		it('locks Save', async () => {
			setupAllRows(['workflow:read']);

			const rendered = await renderSettings();

			expect(getSaveButton(rendered)).toBeDisabled();
		});
	});
});
