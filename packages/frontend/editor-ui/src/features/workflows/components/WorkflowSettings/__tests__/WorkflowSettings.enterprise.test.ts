import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import type { RenderResult } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { Scope } from '@n8n/permissions';
import * as restApiClient from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useRolesStore } from '@n8n/stores/roles.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createTestWorkflow } from '@/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';
import { getDropdownItems, mockedStore, type MockedStore } from '@/__tests__/utils';
import { CREDENTIAL_RESOLVER_EDIT_MODAL_KEY, EnterpriseEditionFeature } from '@/app/constants';
import { useUIStore } from '@/app/stores/ui.store';
import { ProjectTypes, type Project } from '@/features/collaboration/projects/projects.types';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import type { IWorkflowDb } from '@/Interface';
import {
	getOptionLabels,
	getSavedSettings,
	saveSettings,
	selectOption,
	setupWorkflowSettingsTest,
	TEST_WORKFLOW_ID,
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

const track = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const goToUpgrade = vi.fn();
vi.mock('@/app/composables/usePageRedirectionHelper', () => ({
	usePageRedirectionHelper: () => ({ goToUpgrade }),
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof restApiClient>()),
	getCredentialResolvers: vi.fn(),
	getCredentialResolverTypes: vi.fn(),
}));

vi.mock('@n8n/rest-api-client/api/security-settings', () => ({
	getSecuritySettings: vi.fn().mockResolvedValue({ redactionEnforcement: { floor: 'off' } }),
	updateSecuritySettings: vi.fn(),
}));

const renderComponent = createComponentRenderer(WorkflowSettingsVue, {
	global: { stubs: workflowSettingsStubs },
});

type ResolverLockState = {
	scopes: Scope[];
	branchReadOnly: boolean;
};

const createProject = (
	id: string,
	type: Project['type'],
	name: string,
): NonNullable<IWorkflowDb['homeProject']> => ({
	id,
	type,
	name,
	icon: null,
	createdAt: '',
	updatedAt: '',
});

describe('WorkflowSettings enterprise rows', () => {
	let context: WorkflowSettingsTestContext;

	afterEach(() => {
		vi.clearAllMocks();
	});

	async function renderSettings() {
		const rendered = renderComponent({ pinia: context.pinia });
		await flushPromises();
		return rendered;
	}

	describe('caller policy', () => {
		function setupWithSharing(homeProject: IWorkflowDb['homeProject']) {
			context = setupWorkflowSettingsTest({ workflow: { homeProject } });
			context.settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = true;
		}

		it('names the owner in the option for a workflow in a personal project', async () => {
			setupWithSharing(
				createProject('project-1', ProjectTypes.Personal, 'Ada Lovelace <ada@example.com>'),
			);

			const rendered = await renderSettings();

			expect(await getOptionLabels(rendered.getByTestId('workflow-caller-policy'))).toEqual([
				'No other workflows',
				'Workflows created by Ada Lovelace (ada@example.com)',
				'Selected workflows',
				'Any workflow',
			]);
		});

		it('names the project in the option for a workflow in a team project', async () => {
			setupWithSharing(createProject('project-2', ProjectTypes.Team, 'Marketing'));

			const rendered = await renderSettings();

			expect(await getOptionLabels(rendered.getByTestId('workflow-caller-policy'))).toContain(
				'Only workflows in Marketing',
			);
		});

		it('saves the selected policy and the workflow IDs', async () => {
			setupWithSharing(undefined);
			const secondWorkflow = createTestWorkflow({
				id: 'wf-2',
				name: 'Second Workflow',
				active: true,
			});
			context.workflowsListStore.searchWorkflows.mockImplementation(async (params) => {
				if (params.triggerNodeTypes) return [];
				return [secondWorkflow];
			});
			const rendered = await renderSettings();

			await selectOption(rendered.getByTestId('workflow-caller-policy'), 'Selected workflows');
			const callerOptions = await getDropdownItems(
				rendered.getByTestId('workflow-caller-policy-workflow-ids'),
			);
			const secondOption = Array.from(callerOptions).find((option) =>
				option.textContent?.includes('Second Workflow'),
			);
			if (!secondOption) throw new Error('Second Workflow was not listed');
			await userEvent.click(secondOption);
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore)).toMatchObject({
				callerPolicy: 'workflowsFromAList',
				callerIds: 'wf-2',
			});
		});

		it('hides the workflow IDs field for a policy that is not a list', async () => {
			setupWithSharing(undefined);
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				callerPolicy: 'workflowsFromAList',
			});
			const rendered = await renderSettings();
			expect(rendered.getByTestId('workflow-caller-policy-workflow-ids')).toBeVisible();

			await selectOption(rendered.getByTestId('workflow-caller-policy'), 'Any workflow');

			expect(rendered.queryByTestId('workflow-caller-policy-workflow-ids')).toBeNull();
		});
	});

	const resolver = (id: string, name: string) => ({
		id,
		name,
		type: 'editable-type',
		config: '{}',
		createdAt: new Date(),
		updatedAt: new Date(),
	});

	/** One editable resolver, and a user who can list, create and update resolvers. */
	function setupWithResolver(scopes: Scope[] = ['workflow:update']) {
		context = setupWorkflowSettingsTest({ activeModules: ['dynamic-credentials'], scopes });
		context.settingsStore.settings.envFeatureFlags = { N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true };

		vi.mocked(restApiClient.getCredentialResolvers).mockResolvedValue([
			resolver('resolver-1', 'First resolver'),
		]);
		vi.mocked(restApiClient.getCredentialResolverTypes).mockResolvedValue([
			{
				name: 'editable-type',
				displayName: 'Editable resolver',
				options: [{ name: 'url', type: 'string', displayName: 'URL', default: '' }],
			},
		]);

		const rbacStore = useRBACStore();
		rbacStore.addGlobalScope('credentialResolver:list');
		rbacStore.addGlobalScope('credentialResolver:create');
		rbacStore.addGlobalScope('credentialResolver:update');
	}

	describe('credential resolver actions', () => {
		let uiStore: MockedStore<typeof useUIStore>;

		beforeEach(() => {
			setupWithResolver();
			uiStore = mockedStore(useUIStore);
			uiStore.openModalWithData = vi.fn();
		});

		function getModalData() {
			expect(uiStore.openModalWithData).toHaveBeenCalledTimes(1);
			const [{ name, data }] = vi.mocked(uiStore.openModalWithData).mock.calls[0];
			expect(name).toBe(CREDENTIAL_RESOLVER_EDIT_MODAL_KEY);
			return data as {
				resolverId?: string;
				onSave: (resolverId: string) => Promise<void>;
				onDelete: (resolverId: string) => Promise<void>;
			};
		}

		it('selects the resolver that the user creates from the list', async () => {
			const rendered = await renderSettings();

			await getDropdownItems(rendered.getByTestId('credential-resolver'));
			await userEvent.click(
				rendered.getByTestId('workflow-settings-credential-resolver-create-new'),
			);
			await flushPromises();

			const modalData = getModalData();
			expect(modalData.resolverId).toBeUndefined();

			vi.mocked(restApiClient.getCredentialResolvers).mockResolvedValue([
				resolver('resolver-1', 'First resolver'),
				resolver('resolver-new', 'New resolver'),
			]);
			await modalData.onSave('resolver-new');
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore).credentialResolverId).toBe('resolver-new');
		});

		it('opens the editor for the selected resolver and keeps it selected after an edit', async () => {
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				credentialResolverId: 'resolver-1',
			});
			const rendered = await renderSettings();

			await userEvent.click(rendered.getByTestId('workflow-settings-credential-resolver-edit'));

			const modalData = getModalData();
			expect(modalData.resolverId).toBe('resolver-1');

			vi.mocked(restApiClient.getCredentialResolvers).mockResolvedValue([
				resolver('resolver-1', 'Renamed resolver'),
			]);
			await modalData.onSave('resolver-1');
			await flushPromises();

			expect(await getOptionLabels(rendered.getByTestId('credential-resolver'))).toContain(
				'Renamed resolver',
			);
			await saveSettings(rendered);
			expect(getSavedSettings(context.workflowsStore).credentialResolverId).toBe('resolver-1');
		});

		it('clears the selection when the user deletes the selected resolver', async () => {
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				credentialResolverId: 'resolver-1',
			});
			const rendered = await renderSettings();

			await userEvent.click(rendered.getByTestId('workflow-settings-credential-resolver-edit'));
			vi.mocked(restApiClient.getCredentialResolvers).mockResolvedValue([]);
			await getModalData().onDelete('resolver-1');
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore).credentialResolverId).toBe('');
		});

		it('keeps the selection when a different resolver is deleted', async () => {
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				credentialResolverId: 'resolver-1',
			});
			const rendered = await renderSettings();

			await userEvent.click(rendered.getByTestId('workflow-settings-credential-resolver-edit'));
			await getModalData().onDelete('resolver-other');
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore).credentialResolverId).toBe('resolver-1');
		});
	});

	describe('credential resolver actions in a read-only state', () => {
		function setupResolver(options: ResolverLockState) {
			setupWithResolver(options.scopes);
			context.sourceControlStore.preferences.branchReadOnly = options.branchReadOnly;
			context.workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				credentialResolverId: 'resolver-1',
			});
		}

		it.each([
			{ state: 'on a protected branch', scopes: ['workflow:update'], branchReadOnly: true },
			{ state: 'for a user who cannot update', scopes: ['workflow:read'], branchReadOnly: false },
		] satisfies Array<ResolverLockState & { state: string }>)(
			'locks the edit button $state',
			async ({ scopes, branchReadOnly }) => {
				setupResolver({ scopes, branchReadOnly });

				const rendered = await renderSettings();

				expect(rendered.getByTestId('workflow-settings-credential-resolver-edit')).toBeDisabled();
			},
		);

		it('lets a user who can update the workflow edit the resolver', async () => {
			setupResolver({ scopes: ['workflow:update'], branchReadOnly: false });

			const rendered = await renderSettings();

			expect(rendered.getByTestId('workflow-settings-credential-resolver-edit')).toBeEnabled();
		});
	});

	describe('available in MCP', () => {
		const MCP_TEST_ID = 'workflow-settings-available-in-mcp';

		function setupMcp(options: { moduleActive: boolean; accessEnabled: boolean }) {
			context = setupWorkflowSettingsTest({ activeModules: options.moduleActive ? ['mcp'] : [] });
			context.settingsStore.moduleSettings = {
				mcp: {
					mcpAccessEnabled: options.accessEnabled,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: false,
				},
			};
		}

		// The row and the switch share one test id.
		function getMcpSwitch(rendered: RenderResult) {
			const mcpSwitch = rendered
				.getAllByTestId(MCP_TEST_ID)
				.find((element) => element.getAttribute('role') === 'switch');
			if (!mcpSwitch) throw new Error('MCP switch not found');
			return mcpSwitch;
		}

		it('hides the row when the MCP module is not active', async () => {
			setupMcp({ moduleActive: false, accessEnabled: true });

			const rendered = await renderSettings();

			expect(rendered.queryAllByTestId(MCP_TEST_ID)).toHaveLength(0);
		});

		it('hides the row when MCP access is off for the instance', async () => {
			setupMcp({ moduleActive: true, accessEnabled: false });

			const rendered = await renderSettings();

			expect(rendered.queryAllByTestId(MCP_TEST_ID)).toHaveLength(0);
		});

		it('shows the stored value', async () => {
			setupMcp({ moduleActive: true, accessEnabled: true });
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', availableInMCP: true });

			const rendered = await renderSettings();

			expect(getMcpSwitch(rendered)).toHaveAttribute('aria-checked', 'true');
		});

		it('saves the workflow as available and reports the new access', async () => {
			setupMcp({ moduleActive: true, accessEnabled: true });
			const rendered = await renderSettings();
			expect(getMcpSwitch(rendered)).toHaveAttribute('aria-checked', 'false');

			await userEvent.click(getMcpSwitch(rendered));
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore).availableInMCP).toBe(true);
			expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.MCP.USER_GAVE_MCP_ACCESS_TO_WORKFLOW, {
				workflow_id: TEST_WORKFLOW_ID,
			});
		});

		it('saves the workflow as not available and sends no MCP event', async () => {
			setupMcp({ moduleActive: true, accessEnabled: true });
			context.workflowDocumentStore.setSettings({ executionOrder: 'v1', availableInMCP: true });
			const rendered = await renderSettings();

			await userEvent.click(getMcpSwitch(rendered));
			await saveSettings(rendered);

			expect(getSavedSettings(context.workflowsStore).availableInMCP).toBe(false);
			expect(track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.MCP.USER_GAVE_MCP_ACCESS_TO_WORKFLOW,
				expect.anything(),
			);
		});
	});

	describe('data redaction without the project permission', () => {
		it('shows who can change redaction from the lock notice', async () => {
			context = setupWorkflowSettingsTest({ activeModules: ['redaction'] });
			context.settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
			context.workflowDocumentStore.setHomeProject(
				createProject('project-9', ProjectTypes.Team, 'Marketing'),
			);
			const rolesStore = mockedStore(useRolesStore);
			rolesStore.fetchRoleProjectMembers = vi.fn().mockResolvedValue({
				members: [
					{
						userId: 'user-1',
						firstName: 'Ada',
						lastName: 'Lovelace',
						email: 'ada@example.com',
						role: 'project:admin',
					},
				],
			});
			const rendered = await renderSettings();
			expect(rolesStore.fetchRoleProjectMembers).not.toHaveBeenCalled();

			await userEvent.hover(rendered.getByTestId('workflow-settings-redact-production-select'));
			await userEvent.click(await rendered.findByText('View users with access'));
			await flushPromises();

			expect(rolesStore.fetchRoleProjectMembers).toHaveBeenCalledWith('project:admin', 'project-9');
			expect(rendered.getByText('ada@example.com')).toBeVisible();
		});
	});

	describe('data redaction without a license', () => {
		beforeEach(() => {
			context = setupWorkflowSettingsTest({ activeModules: ['redaction'] });
			context.settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = false;
		});

		it('locks the redaction selects', async () => {
			const rendered = await renderSettings();

			for (const testId of [
				'workflow-settings-redact-production-select',
				'workflow-settings-redact-manual-select',
			]) {
				expect(rendered.getByTestId(testId).querySelector('[role="combobox"]')).toBeDisabled();
			}
		});

		it('sends the user to the upgrade page from the Upgrade badge', async () => {
			const rendered = await renderSettings();

			await userEvent.click(rendered.getAllByText('Upgrade')[0]);

			expect(goToUpgrade).toHaveBeenCalledWith('workflow-settings', 'upgrade-data-redaction');
		});
	});
});
