import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';
import type { MockInstance } from 'vitest';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { SYSTEM_RESOLVER_ID, type FrontendSettings } from '@n8n/api-types';
import { i18n, i18nInstance } from '@n8n/i18n';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestWorkflow } from '@/__tests__/mocks';
import { getDropdownItems, mockedStore, type MockedStore } from '@/__tests__/utils';
import { EnterpriseEditionFeature, EXECUTE_WORKFLOW_NODE_TYPE } from '@/app/constants';
import {
	CREDENTIAL_RESOLVER_EDIT_MODAL_KEY,
	WORKFLOW_SETTINGS_MODAL_KEY,
} from '@/app/constants/modals';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';

import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import * as restApiClient from '@n8n/rest-api-client';
import type { WorkflowHistory } from '@n8n/rest-api-client';
import { mock } from 'vitest-mock-extended';
import type { Scope } from '@n8n/permissions';
import { BINARY_MODE_COMBINED } from 'n8n-workflow';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import {
	confirmEngineV2Switch,
	type EngineCompatibilityReason,
} from '@n8n/frontend-module-engine-v2';
import { mockEngineV2Compatibility } from '@n8n/frontend-module-engine-v2/__tests__/mocks';

function expectFieldDisabled(field: HTMLElement, disabled = true) {
	if (disabled) expect(field).toHaveAttribute('data-disabled');
	else expect(field).not.toHaveAttribute('data-disabled');
}

const toast = {
	showMessage: vi.fn(),
	showError: vi.fn(),
};

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => toast,
}));

// The modal is mounted globally, so it can be opened from views whose route has no
// `workflowId` param (e.g. the AI artifact view). The whole suite runs under that
// condition: the workflow id must always come from the document store, never the route.
vi.mock('vue-router', async () => ({
	useRouter: vi.fn(),
	useRoute: () =>
		reactive({
			params: {},
			query: {},
		}),
	RouterLink: {
		template: '<a><slot /></a>',
	},
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => {
	const actual = await importOriginal<typeof restApiClient>();
	return {
		...actual,
		getCredentialResolvers: vi.fn(),
		getCredentialResolverTypes: vi.fn().mockResolvedValue([]),
	};
});

vi.mock('@n8n/frontend-module-engine-v2', async (importOriginal) => ({
	...(await importOriginal<object>()),
	confirmEngineV2Switch: vi.fn(),
}));

const openEngineV2Findings = vi.fn();
vi.mock('@/app/composables/useOpenEngineV2Findings', () => ({
	useOpenEngineV2Findings: () => openEngineV2Findings,
}));

const getSecuritySettings = vi.fn();
vi.mock('@n8n/rest-api-client/api/security-settings', () => ({
	getSecuritySettings: (...args: unknown[]) => getSecuritySettings(...args),
	updateSecuritySettings: vi.fn(),
}));

const DEFAULT_SECURITY_SETTINGS = {
	personalSpacePublishing: false,
	personalSpaceSharing: false,
	publishedPersonalWorkflowsCount: 0,
	sharedPersonalWorkflowsCount: 0,
	sharedPersonalCredentialsCount: 0,
	managedByEnv: false,
};

let workflowsStore: MockedStore<typeof useWorkflowsStore>;
let workflowsListStore: MockedStore<typeof useWorkflowsListStore>;
let settingsStore: MockedStore<typeof useSettingsStore>;
let sourceControlStore: MockedStore<typeof useSourceControlStore>;
let projectsStore: MockedStore<typeof useProjectsStore>;
let pinia: ReturnType<typeof createTestingPinia>;

let searchWorkflowsSpy: MockInstance<(typeof workflowsListStore)['searchWorkflows']>;
let workflowDocumentStore: ReturnType<typeof useWorkflowDocumentStore>;

const workflowSettingsStubs = {
	// Stub N8nSwitch to prevent spurious update:model-value emissions in jsdom.
	// userEvent.click simulates pointer movement that can trigger the switch
	// during mouse path traversal, toggling executionTimeout and breaking save.
	N8nSwitch: {
		props: ['modelValue', 'disabled'],
		emits: ['update:modelValue'],
		template:
			'<button type="button" :data-test-id="$attrs[\'data-test-id\']" :aria-checked="!!modelValue" role="switch" :disabled="disabled" @click="$emit(\'update:modelValue\', !modelValue)" />',
	},
	ParameterInputFull: {
		props: ['value', 'isReadOnly', 'path'],
		emits: ['update'],
		template: `
			<input
				:data-test-id="$attrs['data-test-id']"
				:value="value"
				:disabled="isReadOnly"
				@input="$emit('update', { name: path, value: $event.target.value })"
			/>
		`,
	},
};

const createComponent = createComponentRenderer(WorkflowSettingsVue, {
	global: {
		stubs: workflowSettingsStubs,
	},
});

const createComponentWithCustomTelemetryTagsStub = createComponentRenderer(WorkflowSettingsVue, {
	global: {
		stubs: {
			...workflowSettingsStubs,
			WorkflowCustomTelemetryTags: {
				props: ['modelValue', 'isReadOnly', 'saveTags'],
				emits: ['update:modelValue', 'validity-change'],
				methods: {
					async saveCustomTelemetryTags() {
						const tags = [{ key: 'env', value: 'production' }];
						try {
							await this.saveTags(tags);
						} catch {
							return;
						}
						this.$emit('update:modelValue', tags);
					},
				},
				template: `
					<div data-test-id="workflow-settings-custom-telemetry-tags">
						<button
							type="button"
							data-test-id="workflow-settings-custom-telemetry-tags-update"
							@click="$emit('update:modelValue', [{ key: 'env', value: 'production' }])"
						/>
						<button
							type="button"
							data-test-id="workflow-settings-custom-telemetry-tags-save-immediate"
							@click="saveCustomTelemetryTags"
						/>
						<button
							type="button"
							data-test-id="workflow-settings-custom-telemetry-tags-invalid"
							@click="$emit('validity-change', true)"
						/>
					</div>
				`,
			},
		},
	},
});

describe('WorkflowSettingsVue', () => {
	beforeEach(async () => {
		getSecuritySettings.mockResolvedValue({
			...DEFAULT_SECURITY_SETTINGS,
			redactionEnforcement: { floor: 'off' },
		});
		pinia = createTestingPinia({ stubActions: false });
		useUIStore().openModal(WORKFLOW_SETTINGS_MODAL_KEY);
		workflowsStore = mockedStore(useWorkflowsStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		settingsStore = mockedStore(useSettingsStore);
		vi.spyOn(useNodeTypesStore(), 'isNodeTypeUnavailable').mockReturnValue(false);
		sourceControlStore = mockedStore(useSourceControlStore);
		projectsStore = mockedStore(useProjectsStore);

		// Mock specific store actions that tests assert on
		workflowsStore.updateWorkflow = vi.fn();
		workflowsListStore.fetchWorkflow = vi.fn();
		// Component calls this on mount; avoid a real XHR with stubActions: false.
		settingsStore.getTimezones = vi.fn().mockResolvedValue({});

		// Create document store on the main pinia (same one the component uses).
		// With stubActions: false, setSettings and getSettingsSnapshot work normally.
		workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId('1'));

		settingsStore.settings = mock<FrontendSettings>({
			enterprise: {},
			envFeatureFlags: {
				N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true,
			},
			activeModules: ['dynamic-credentials'],
			releaseChannel: 'stable',
		});
		vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
		workflowsStore.setWorkflowId('1');
		workflowDocumentStore.setName('Test Workflow');
		// Populate workflowsById to mark workflow as existing (not new)
		const testWorkflow = createTestWorkflow({
			id: '1',
			name: 'Test Workflow',
			active: true,
			scopes: ['workflow:update'],
		});
		workflowsListStore.workflowsById = { '1': testWorkflow };
		searchWorkflowsSpy = workflowsListStore.searchWorkflows.mockResolvedValue([testWorkflow]);
		workflowsListStore.getWorkflowById.mockImplementation(() => testWorkflow);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should render correctly', async () => {
		settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = false;
		const { getByTestId } = createComponent({ pinia });
		await flushPromises();
		expect(getByTestId('workflow-settings-dialog')).toBeVisible();
	});

	it.each([
		['workflow-settings-error-workflow', 'workflowSettings.errorWorkflow.placeholder'],
		['workflow-settings-timezone', 'workflowSettings.timezone.placeholder'],
	])('should localize the placeholder of %s', async (testId, key) => {
		const originalLocale = i18nInstance.global.locale.value;
		i18nInstance.global.setLocaleMessage('test-locale', { [key]: 'Translated placeholder' });
		i18nInstance.global.locale.value = 'test-locale';
		i18n.clearCache();

		try {
			settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = false;
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(getByTestId(testId).outerHTML).toContain('Translated placeholder');
		} finally {
			i18nInstance.global.locale.value = originalLocale;
			i18n.clearCache();
		}
	});

	it('should localize the selected execution logic label', async () => {
		const originalLocale = i18nInstance.global.locale.value;
		i18nInstance.global.setLocaleMessage('test-locale', {
			'workflowSettings.executionLogic.v1.title': 'Translated logic',
		});
		i18nInstance.global.locale.value = 'test-locale';
		i18n.clearCache();

		try {
			settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = false;
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(getByTestId('workflow-settings-execution-order').textContent).toContain(
				'Translated logic',
			);
		} finally {
			i18nInstance.global.locale.value = originalLocale;
			i18n.clearCache();
		}
	});

	it('should not render workflow caller policy when sharing is not enabled', async () => {
		settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = false;
		const { getByTestId } = createComponent({ pinia });

		await flushPromises();

		expect(
			within(getByTestId('workflow-settings-dialog')).queryByTestId('workflow-caller-policy'),
		).not.toBeInTheDocument();
	});

	it('should render workflow caller policy when sharing is enabled', async () => {
		settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = true;
		const { getByTestId } = createComponent({ pinia });

		await flushPromises();

		expect(getByTestId('workflow-caller-policy')).toBeVisible();
	});

	it('should lock caller policy to none when executeWorkflow is excluded', async () => {
		settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = true;
		vi.mocked(useNodeTypesStore().isNodeTypeUnavailable).mockImplementation(
			(type) => type === EXECUTE_WORKFLOW_NODE_TYPE,
		);
		workflowDocumentStore.setSettings({
			callerPolicy: 'workflowsFromAList',
			callerIds: 'abc',
			executionOrder: 'v1',
		});

		const { getByTestId, queryByTestId } = createComponent({ pinia });
		await flushPromises();

		expectFieldDisabled(getByTestId('workflow-caller-policy-select'));
		expect(queryByTestId('workflow-caller-policy-workflow-ids')).not.toBeInTheDocument();
	});

	describe('Custom span attributes', () => {
		beforeEach(() => {
			settingsStore.settings.activeModules = ['dynamic-credentials', 'otel'];
			settingsStore.settings.enterprise.otelCustomSpanAttributes = true;
			settingsStore.moduleSettings = {
				otel: {
					enabled: true,
				},
			};
		});

		it('should show custom span attribute settings when OTel custom span attributes are enabled', async () => {
			const { getByTestId } = createComponentWithCustomTelemetryTagsStub({ pinia });

			await flushPromises();

			expect(getByTestId('workflow-settings-custom-telemetry-tags')).toBeVisible();
		});

		it('should hide custom telemetry tag settings when OTel is disabled', async () => {
			settingsStore.moduleSettings = {
				otel: {
					enabled: false,
				},
			};
			const { queryByTestId } = createComponentWithCustomTelemetryTagsStub({ pinia });

			await flushPromises();

			expect(queryByTestId('workflow-settings-custom-telemetry-tags')).not.toBeInTheDocument();
		});

		it('should hide custom span attribute settings when OTel custom span attributes are not licensed', async () => {
			settingsStore.settings.enterprise.otelCustomSpanAttributes = false;
			const { queryByTestId } = createComponentWithCustomTelemetryTagsStub({ pinia });

			await flushPromises();

			expect(queryByTestId('workflow-settings-custom-telemetry-tags')).not.toBeInTheDocument();
		});

		it('should save workflow settings with custom span attributes emitted by the child', async () => {
			const { getByTestId, getByRole } = createComponentWithCustomTelemetryTagsStub({ pinia });
			await flushPromises();

			await userEvent.click(getByTestId('workflow-settings-custom-telemetry-tags-update'));
			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				'1',
				expect.objectContaining({
					settings: expect.objectContaining({
						customTelemetryTags: [{ key: 'env', value: 'production' }],
					}),
				}),
			);
		});

		it('should persist custom span attributes immediately with a partial settings payload', async () => {
			workflowDocumentStore.setChecksum('test-checksum');
			const { getByTestId } = createComponentWithCustomTelemetryTagsStub({ pinia });
			await flushPromises();

			await userEvent.click(getByTestId('workflow-settings-custom-telemetry-tags-save-immediate'));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith('1', {
				settings: {
					customTelemetryTags: [{ key: 'env', value: 'production' }],
				},
				expectedChecksum: 'test-checksum',
			});
			expect(workflowDocumentStore.settings.customTelemetryTags).toEqual([
				{ key: 'env', value: 'production' },
			]);
		});

		it('should show an error when immediate custom span attribute persistence fails', async () => {
			const error = new Error('Save failed');
			workflowsStore.updateWorkflow.mockRejectedValue(error);
			const { getByTestId } = createComponentWithCustomTelemetryTagsStub({ pinia });
			await flushPromises();

			await userEvent.click(getByTestId('workflow-settings-custom-telemetry-tags-save-immediate'));

			await waitFor(() => {
				expect(toast.showError).toHaveBeenCalledWith(error, 'Problem saving settings');
			});
			expect(workflowDocumentStore.settings.customTelemetryTags).toBeUndefined();
		});

		it('should disable workflow settings save when custom span attributes are invalid', async () => {
			const { getByTestId, getByRole } = createComponentWithCustomTelemetryTagsStub({ pinia });
			await flushPromises();

			await userEvent.click(getByTestId('workflow-settings-custom-telemetry-tags-invalid'));

			expect(getByRole('button', { name: 'Save' })).toBeDisabled();
		});
	});

	it('should render list of workflows field when policy is set to workflowsFromAList', async () => {
		settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = true;
		const { getByTestId } = createComponent({ pinia });

		await flushPromises();
		const dropdownItems = await getDropdownItems(getByTestId('workflow-caller-policy'));
		await userEvent.click(dropdownItems[2]);

		expect(getByTestId('workflow-caller-policy-workflow-ids')).toBeVisible();
	});

	describe('Error Workflow', () => {
		it('should fetch all workflows and render them in the error workflows dropdown', async () => {
			settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = true;
			const { getByTestId } = createComponent({ pinia });

			await flushPromises();
			const dropdownItems = await getDropdownItems(getByTestId('error-workflow'));

			expect(dropdownItems).toHaveLength(1);
			expect(dropdownItems[0]).toHaveTextContent('Test Workflow');
			expect(searchWorkflowsSpy).toHaveBeenCalledTimes(1);
			expect(searchWorkflowsSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					query: undefined,
				}),
			);
		});

		it('should show the settings while the error workflows load', async () => {
			workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				errorWorkflow: '1',
				callerPolicy: 'workflowsFromAList',
				callerIds: '1234',
			});
			const selectedWorkflow = createTestWorkflow({ id: '1', name: 'Test Workflow', active: true });
			// The list of error workflows does not arrive. The lookup of the selected workflow does.
			searchWorkflowsSpy.mockImplementation(async ({ ids }) =>
				ids ? [selectedWorkflow] : await new Promise(() => {}),
			);

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			// The dialog fills this field only after it leaves its loading state.
			expect(getByTestId('workflow-caller-policy-workflow-ids')).toHaveValue('1234');
			// The field shows the name of the selected workflow, not its id.
			expect(within(getByTestId('error-workflow')).getByRole('combobox')).toHaveValue(
				'Test Workflow',
			);
			expect(searchWorkflowsSpy).toHaveBeenCalledWith(
				expect.objectContaining({ ids: ['1'], select: ['id', 'name', 'active'] }),
			);
		});

		it('should keep the selected workflow when a search result does not contain it', async () => {
			workflowDocumentStore.setSettings({ executionOrder: 'v1', errorWorkflow: '1' });
			const selectedWorkflow = createTestWorkflow({ id: '1', name: 'Test Workflow', active: true });
			const otherWorkflow = createTestWorkflow({ id: '2', name: 'Other Workflow', active: true });
			// The first list does not arrive before the user types.
			searchWorkflowsSpy.mockImplementation(async ({ ids, query }) => {
				if (ids) return [selectedWorkflow];
				if (query) return [otherWorkflow];
				return await new Promise(() => {});
			});

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const input = within(getByTestId('error-workflow')).getByRole('combobox');
			await userEvent.type(input, 'Other');
			await vi.waitFor(() =>
				expect(searchWorkflowsSpy).toHaveBeenCalledWith(
					expect.objectContaining({ query: 'Other' }),
				),
			);
			await flushPromises();
			// Abandon the search.
			await userEvent.keyboard('{Escape}');
			input.blur();

			await vi.waitFor(() => expect(input).toHaveValue('Test Workflow'));
		});

		it('shows the placeholder when no error workflow is set and saves that as no workflow', async () => {
			workflowDocumentStore.setSettings({
				executionOrder: 'v1',
			});

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			const input = within(getByTestId('error-workflow')).getByRole('combobox');
			expect(input).toHaveAttribute('placeholder', 'Select workflow');
			expect(input).toHaveValue('');

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({
					settings: expect.objectContaining({ errorWorkflow: 'DEFAULT' }),
				}),
			);
		});

		it('shows an empty field when the selection is cleared and still saves DEFAULT', async () => {
			workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				errorWorkflow: 'some-workflow-id',
			});

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			await userEvent.click(
				within(getByTestId('error-workflow')).getByRole('button', { name: 'Clear selection' }),
			);
			await flushPromises();

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({
					settings: expect.objectContaining({ errorWorkflow: 'DEFAULT' }),
				}),
			);
		});

		it('should save workflow with errorWorkflow when a specific workflow is selected', async () => {
			workflowDocumentStore.setSettings({
				executionOrder: 'v1',
			});

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			const dropdownItems = await getDropdownItems(getByTestId('error-workflow'));
			expect(dropdownItems[0]).toHaveTextContent('Test Workflow');
			await userEvent.click(dropdownItems[0]);
			await flushPromises();

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({
					settings: expect.objectContaining({ errorWorkflow: '1' }),
				}),
			);
		});
	});

	it('should not remove valid workflow ID characters including hyphens and underscores', async () => {
		const validWorkflowList =
			'1234567890, abcde, efgh, 1234, luPpn77f_KhU1e-F9bQXu, another-valid_id';

		settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = true;
		const { getByTestId } = createComponent({ pinia });

		await flushPromises();

		const dropdownItems = await getDropdownItems(getByTestId('workflow-caller-policy'));
		await userEvent.click(dropdownItems[2]);

		await userEvent.type(getByTestId('workflow-caller-policy-workflow-ids'), validWorkflowList);

		expect(getByTestId('workflow-caller-policy-workflow-ids')).toHaveValue(validWorkflowList);
	});

	it('should remove invalid workflow ID characters', async () => {
		const invalidWorkflowList = '1234567890@, abc/de, ef*gh, 12%34';
		const cleanedUpWorkflowList = '1234567890, abcde, efgh, 1234';

		settingsStore.settings.enterprise[EnterpriseEditionFeature.Sharing] = true;
		const { getByTestId } = createComponent({ pinia });

		await flushPromises();

		const dropdownItems = await getDropdownItems(getByTestId('workflow-caller-policy'));
		await userEvent.click(dropdownItems[2]);

		await userEvent.type(getByTestId('workflow-caller-policy-workflow-ids'), invalidWorkflowList);

		expect(getByTestId('workflow-caller-policy-workflow-ids')).toHaveValue(cleanedUpWorkflowList);
	});

	test.each([
		['workflow-settings-save-failed-executions', 'Default - Save', () => {}],
		[
			'workflow-settings-save-failed-executions',
			'Default - Do not save',
			() => {
				settingsStore.saveDataErrorExecution = 'none';
			},
		],
		['workflow-settings-save-success-executions', 'Default - Save', () => {}],
		[
			'workflow-settings-save-success-executions',
			'Default - Do not save',
			() => {
				settingsStore.saveDataSuccessExecution = 'none';
			},
		],
		[
			'workflow-settings-save-manual-executions',
			'Default - Save',
			() => {
				settingsStore.saveManualExecutions = true;
			},
		],
		['workflow-settings-save-manual-executions', 'Default - Do not save', () => {}],
		[
			'workflow-settings-save-execution-progress',
			'Default - Save',
			() => {
				settingsStore.saveDataProgressExecution = true;
			},
		],
		['workflow-settings-save-execution-progress', 'Default - Do not save', () => {}],
	])(
		'should show %s dropdown correct default value as %s',
		async (testId, optionText, storeSetter) => {
			storeSetter();
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const dropdownItems = await getDropdownItems(getByTestId(testId));

			expect(dropdownItems[0]).toHaveTextContent(optionText);
		},
	);

	it.each([
		['saveManualExecutions', 'Save', true, 'workflow-settings-save-manual-executions'],
		['saveManualExecutions', 'Do not save', false, 'workflow-settings-save-manual-executions'],
		['saveExecutionProgress', 'Save', true, 'workflow-settings-save-execution-progress'],
		['saveExecutionProgress', 'Do not save', false, 'workflow-settings-save-execution-progress'],
	] as const)(
		'should save %s "%s" as the boolean %s',
		async (setting, optionLabel, expected, testId) => {
			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			const dropdownItems = await getDropdownItems(getByTestId(testId));
			const option = Array.from(dropdownItems).find(
				(item) => item.textContent?.trim() === optionLabel,
			);
			if (!option) {
				throw new Error(`Missing option ${optionLabel}`);
			}
			await userEvent.click(option);
			await userEvent.click(getByRole('button', { name: 'Save' }));
			await flushPromises();

			// The select emits the option key as a string. The saved value must stay a boolean.
			const [, data] = workflowsStore.updateWorkflow.mock.calls[0];
			expect(data.settings?.[setting]).toBe(expected);
			expect(workflowDocumentStore.getSettingsSnapshot()[setting]).toBe(expected);
		},
	);

	it('should save time saved per execution correctly', async () => {
		workflowDocumentStore.setSettings({ timeSavedMode: 'fixed' });
		const { getByTestId, getByRole } = createComponent({ pinia });
		await flushPromises();
		await waitFor(() => {
			expect(getByTestId('workflow-settings-time-saved-per-execution')).toBeVisible();
		});

		const timeSavedPerExecutionInput = getByTestId(
			'workflow-settings-time-saved-per-execution',
		)?.querySelector('input');

		await userEvent.type(timeSavedPerExecutionInput as Element, '10');
		expect(timeSavedPerExecutionInput).toHaveValue('10');

		await userEvent.click(getByRole('button', { name: 'Save' }));
		expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ settings: expect.objectContaining({ timeSavedPerExecution: 10 }) }),
		);
	});

	it('should remove time saved per execution setting', async () => {
		workflowDocumentStore.setSettings({ timeSavedMode: 'fixed', timeSavedPerExecution: 10 });

		const { getByTestId, getByRole } = createComponent({ pinia });
		await flushPromises();
		await waitFor(() => {
			expect(getByTestId('workflow-settings-time-saved-per-execution')).toBeVisible();
		});

		const timeSavedPerExecutionInput = getByTestId(
			'workflow-settings-time-saved-per-execution',
		)?.querySelector('input');
		await waitFor(() => expect(timeSavedPerExecutionInput).toHaveValue('10'));

		await userEvent.clear(timeSavedPerExecutionInput as Element);
		expect(timeSavedPerExecutionInput).not.toHaveValue();

		await userEvent.click(getByRole('button', { name: 'Save' }));
		expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({
				settings: expect.not.objectContaining({ timeSavedPerExecution: 10 }),
			}),
		);
	});

	it('should disable save time saved per execution if env is read-only', async () => {
		workflowDocumentStore.setSettings({ timeSavedMode: 'fixed' });
		sourceControlStore.preferences.branchReadOnly = true;

		const { getByTestId } = createComponent({ pinia });
		await flushPromises();
		await waitFor(() => {
			expect(getByTestId('workflow-settings-time-saved-per-execution')).toBeVisible();
		});

		const timeSavedPerExecutionInput = getByTestId(
			'workflow-settings-time-saved-per-execution',
		)?.querySelector('input');

		expect(timeSavedPerExecutionInput).toBeDisabled();
	});

	it('should disable save time saved per execution if user has no permission to update workflow', async () => {
		workflowDocumentStore.setSettings({ timeSavedMode: 'fixed' });

		const readOnlyWorkflow = createTestWorkflow({
			id: '1',
			name: 'Test Workflow',
			active: true,
			scopes: ['workflow:read'],
		});
		workflowsListStore.workflowsById = { '1': readOnlyWorkflow };
		workflowsListStore.getWorkflowById.mockImplementation(() => readOnlyWorkflow);

		const { getByTestId } = createComponent({ pinia });
		await flushPromises();
		await waitFor(() => {
			expect(getByTestId('workflow-settings-time-saved-per-execution')).toBeVisible();
		});

		const timeSavedPerExecutionInput = getByTestId(
			'workflow-settings-time-saved-per-execution',
		)?.querySelector('input');

		expect(timeSavedPerExecutionInput).toBeDisabled();
	});

	describe('Engine type', () => {
		const deactivateEngineV2Module = () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockImplementation(
				(name: string) => name !== 'engine-v2',
			);
		};

		it('should not render the engine type row when the engine-v2 module is inactive', async () => {
			deactivateEngineV2Module();

			const { queryByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(queryByTestId('workflow-settings-engine-type')).not.toBeInTheDocument();
		});

		it('should offer v1 and v2 (Beta) as engine type options', async () => {
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-engine-type-select'),
			);

			expect(dropdownItems).toHaveLength(2);
			expect(dropdownItems[0]).toHaveTextContent('v1');
			expect(dropdownItems[1]).toHaveTextContent('v2 (Beta)');
		});

		it.each([
			['v2', 'v2 (Beta)'],
			['v1', 'v1'],
			[undefined, 'v1'],
		] as const)('should select the option for engineType %s', async (engineType, label) => {
			workflowDocumentStore.setSettings(engineType ? { engineType } : {});

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-engine-type-select'),
			);
			const selectedItem = Array.from(dropdownItems).find(
				(item) => item.getAttribute('data-state') === 'checked',
			);
			expect(selectedItem).toHaveTextContent(label);
		});

		it.each([
			[undefined, 'v2'],
			['v1', 'v2'],
			['v2', 'v1'],
		] as const)(
			'should save engineType %s as %s after the option is selected',
			async (engineType, expected) => {
				workflowDocumentStore.setSettings(engineType ? { engineType } : {});

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				const dropdownItems = await getDropdownItems(
					getByTestId('workflow-settings-engine-type-select'),
				);
				await userEvent.click(dropdownItems[expected === 'v2' ? 1 : 0]);
				await userEvent.click(getByRole('button', { name: 'Save' }));

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ engineType: expected }),
					}),
				);
			},
		);

		it.each([
			[undefined, 'v2'],
			['v1', 'v2'],
			['v2', 'v1'],
		] as const)(
			'should hold the new engineType in the document after a change from %s to %s',
			async (engineType, expected) => {
				workflowDocumentStore.setSettings(engineType ? { engineType } : {});

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				const dropdownItems = await getDropdownItems(
					getByTestId('workflow-settings-engine-type-select'),
				);
				await userEvent.click(dropdownItems[expected === 'v2' ? 1 : 0]);
				await userEvent.click(getByRole('button', { name: 'Save' }));
				await flushPromises();

				// A later save before a run sends the document settings, so they must match the saved value.
				expect(workflowDocumentStore.getSettingsSnapshot().engineType).toBe(expected);
			},
		);

		it('should not add engineType to the saved settings when the select is untouched', async () => {
			const { getByRole } = createComponent({ pinia });
			await flushPromises();

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledTimes(1);
			const [, data] = workflowsStore.updateWorkflow.mock.calls[0];
			expect(data.settings).not.toHaveProperty('engineType');
		});

		it('should keep a stored engineType v2 on save when the engine-v2 module is inactive', async () => {
			deactivateEngineV2Module();
			workflowDocumentStore.setSettings({ engineType: 'v2' });

			const { getByRole } = createComponent({ pinia });
			await flushPromises();

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({
					settings: expect.objectContaining({ engineType: 'v2' }),
				}),
			);
		});

		describe('Engine v2 compatibility', () => {
			const nodeReason = (code: EngineCompatibilityReason['code']): EngineCompatibilityReason => ({
				code,
				kind: 'temporary',
				severity: 'blocking',
				nodeId: 'node-1',
				nodeName: 'HTTP Request',
				message: `${code}.`,
			});
			const workflowReason: EngineCompatibilityReason = {
				code: 'REDACTION_POLICY',
				kind: 'temporary',
				severity: 'warning',
				message: 'Redaction.',
			};
			// Two reasons on one node and one on the workflow: two issues.
			const reasons = [
				nodeReason('RETRY_ON_FAIL'),
				nodeReason('CONTINUE_ERROR_OUTPUT'),
				workflowReason,
			];

			async function selectEngine(getByTestId: (id: string) => HTMLElement, engine: 'v1' | 'v2') {
				const dropdownItems = await getDropdownItems(
					getByTestId('workflow-settings-engine-type-select'),
				);
				await userEvent.click(dropdownItems[engine === 'v2' ? 1 : 0]);
				await flushPromises();
			}

			const selectedEngine = (getByTestId: (id: string) => HTMLElement) =>
				getByTestId('workflow-settings-engine-type-select').textContent?.trim();

			beforeEach(() => {
				vi.mocked(confirmEngineV2Switch).mockResolvedValue(false);
			});

			it('describes both engines in the dropdown', async () => {
				const { getByTestId } = createComponent({ pinia });
				await flushPromises();

				const dropdownItems = await getDropdownItems(
					getByTestId('workflow-settings-engine-type-select'),
				);
				expect(dropdownItems[0]).toHaveTextContent(
					'The current execution engine. It supports every node and setting.',
				);
				expect(dropdownItems[1]).toHaveTextContent(
					"The next generation of the n8n execution engine. More scalable, performant, and reliable. Try it early, while it's in beta.",
				);
			});

			it('shows no compatibility warning and runs no check when Settings opens', async () => {
				const { checkWorkflow } = mockEngineV2Compatibility({ reasons });
				workflowDocumentStore.setSettings({ engineType: 'v2' });

				const { queryByText } = createComponent({ pinia });
				await flushPromises();

				expect(queryByText(/compatibility issues? with Engine v2/)).not.toBeInTheDocument();
				expect(checkWorkflow).not.toHaveBeenCalled();
				expect(confirmEngineV2Switch).not.toHaveBeenCalled();
			});

			it('asks for confirmation when the user selects v2 and the workflow has issues', async () => {
				mockEngineV2Compatibility({ reasons });

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();
				await selectEngine(getByTestId, 'v2');

				expect(confirmEngineV2Switch).toHaveBeenCalledWith({
					count: 2,
					hasBlocking: true,
					hasPublishedVersion: false,
				});
			});

			it('tells the confirmation that the workflow has a published version', async () => {
				mockEngineV2Compatibility({ reasons });
				workflowDocumentStore.setActiveState({
					activeVersionId: 'version-1',
					activeVersion: mock<WorkflowHistory>({ versionId: 'version-1', settings: {} }),
				});

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();
				await selectEngine(getByTestId, 'v2');

				expect(confirmEngineV2Switch).toHaveBeenCalledWith(
					expect.objectContaining({ hasPublishedVersion: true }),
				);
			});

			it('restores the earlier value on "Keep Engine v1", so Save sends no engineType', async () => {
				mockEngineV2Compatibility({ reasons });
				vi.mocked(confirmEngineV2Switch).mockResolvedValue(false);

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();
				await selectEngine(getByTestId, 'v2');

				expect(selectedEngine(getByTestId)).toBe('v1');
				expect(workflowsStore.updateWorkflow).not.toHaveBeenCalled();

				await userEvent.click(getByRole('button', { name: 'Save' }));
				const [, data] = workflowsStore.updateWorkflow.mock.calls[0];
				expect(data.settings).not.toHaveProperty('engineType');
				expect(openEngineV2Findings).not.toHaveBeenCalled();
			});

			it('restores v1 on "Keep Engine v1" when v1 was stored', async () => {
				mockEngineV2Compatibility({ reasons });
				workflowDocumentStore.setSettings({ engineType: 'v1' });

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();
				await selectEngine(getByTestId, 'v2');

				expect(selectedEngine(getByTestId)).toBe('v1');
			});

			it('saves v2 and opens the findings on "Switch and fix issues"', async () => {
				mockEngineV2Compatibility({ reasons });
				vi.mocked(confirmEngineV2Switch).mockResolvedValue(true);
				workflowsStore.updateWorkflow.mockResolvedValue(createTestWorkflow({ id: '1' }));

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();
				await selectEngine(getByTestId, 'v2');

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					'1',
					expect.objectContaining({
						settings: expect.objectContaining({ engineType: 'v2' }),
					}),
				);
				expect(openEngineV2Findings).toHaveBeenCalledWith('1');
			});

			it('stays on v2 and opens no findings when the save fails', async () => {
				mockEngineV2Compatibility({ reasons });
				vi.mocked(confirmEngineV2Switch).mockResolvedValue(true);
				workflowsStore.updateWorkflow.mockRejectedValue(new Error('Conflict'));

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();
				await selectEngine(getByTestId, 'v2');

				expect(toast.showError).toHaveBeenCalled();
				expect(openEngineV2Findings).not.toHaveBeenCalled();
				expect(selectedEngine(getByTestId)).toBe('v2 (Beta)');
			});

			it('asks nothing when the user selects v2 and the workflow has no issues', async () => {
				mockEngineV2Compatibility({ reasons: [] });

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();
				await selectEngine(getByTestId, 'v2');
				await userEvent.click(getByRole('button', { name: 'Save' }));

				expect(confirmEngineV2Switch).not.toHaveBeenCalled();
				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ engineType: 'v2' }),
					}),
				);
			});

			it('asks nothing when the user selects v1', async () => {
				mockEngineV2Compatibility({ reasons });
				workflowDocumentStore.setSettings({ engineType: 'v2' });

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();
				await selectEngine(getByTestId, 'v1');

				expect(confirmEngineV2Switch).not.toHaveBeenCalled();
			});

			it('checks the settings as Save sends them, so a redaction floor adds no issue', async () => {
				vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
				settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
				getSecuritySettings.mockResolvedValue({
					...DEFAULT_SECURITY_SETTINGS,
					redactionEnforcement: { floor: 'production' },
				});
				workflowDocumentStore.setSettings({ redactionPolicy: 'none' });
				// The real rule: any redaction policy other than "none" is a warning.
				const { checkWorkflow } = mockEngineV2Compatibility({
					reasons: (workflow) =>
						(workflow.settings?.redactionPolicy ?? 'none') === 'none' ? [] : [workflowReason],
				});

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				// The floor shows production as redacted, but Save keeps the stored policy.
				expect(getByTestId('workflow-settings-redact-production-select')).toHaveTextContent(
					'Redact',
				);
				await selectEngine(getByTestId, 'v2');
				expect(confirmEngineV2Switch).not.toHaveBeenCalled();

				await userEvent.click(getByRole('button', { name: 'Save' }));
				const [, data] = workflowsStore.updateWorkflow.mock.calls[0];
				expect(checkWorkflow).toHaveBeenLastCalledWith(
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: data.settings?.redactionPolicy }),
					}),
				);
			});

			it('follows a change to another setting in the same form', async () => {
				mockEngineV2Compatibility({
					reasons: (workflow) =>
						(workflow.settings?.redactionPolicy ?? 'none') === 'none' ? [] : [workflowReason],
				});
				settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
				projectsStore.personalProject = mock<Project>({
					scopes: ['workflow:enableRedaction', 'workflow:disableRedaction'],
				});

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();

				const dropdownItems = await getDropdownItems(
					getByTestId('workflow-settings-redact-production-select'),
				);
				await userEvent.click(dropdownItems[1]);
				await flushPromises();
				await selectEngine(getByTestId, 'v2');

				expect(confirmEngineV2Switch).toHaveBeenCalledWith({
					count: 1,
					hasBlocking: false,
					hasPublishedVersion: false,
				});
			});
		});

		it('should disable the select if env is read-only', async () => {
			sourceControlStore.preferences.branchReadOnly = true;

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			expectFieldDisabled(getByTestId('workflow-settings-engine-type-select'));
		});

		it('should disable the select if user has no permission to update workflow', async () => {
			const readOnlyWorkflow = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				scopes: ['workflow:read'],
			});
			workflowsListStore.workflowsById = { '1': readOnlyWorkflow };
			workflowsListStore.getWorkflowById.mockImplementation(() => readOnlyWorkflow);

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			expectFieldDisabled(getByTestId('workflow-settings-engine-type-select'));
		});
	});

	describe('Execution Order & Binary Mode', () => {
		it('should hide the Execution Logic row when the engine type is v2', async () => {
			workflowDocumentStore.setSettings({ engineType: 'v2' });

			const { queryByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(queryByTestId('workflow-settings-execution-order')).not.toBeInTheDocument();
		});

		it('should show the Execution Logic row for a stored engine v2 when the engine-v2 module is inactive', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockImplementation(
				(name: string) => name !== 'engine-v2',
			);
			workflowDocumentStore.setSettings({ engineType: 'v2' });

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(getByTestId('workflow-settings-execution-order')).toBeInTheDocument();
		});

		it('should render execution order dropdown with correct options', async () => {
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-execution-order'),
			);

			expect(dropdownItems.length).toBeGreaterThanOrEqual(2);
			expect(dropdownItems[0]).toHaveTextContent(
				'Executes the first node of each branch, then the second node of each branch, and so on.',
			);
			expect(dropdownItems[1]).toHaveTextContent(
				'Executes each branch in turn, from topmost to bottommost, completing one branch before starting another.',
			);
		});

		it('should set binaryMode to separate when selecting v0', async () => {
			workflowDocumentStore.setSettings({ executionOrder: 'v1', binaryMode: BINARY_MODE_COMBINED });

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-execution-order'),
			);
			await userEvent.click(dropdownItems[0]);

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({
					settings: expect.objectContaining({
						executionOrder: 'v0',
						binaryMode: 'separate',
					}),
				}),
			);
		});

		it('should set binaryMode to separate when selecting v1', async () => {
			workflowDocumentStore.setSettings({ executionOrder: 'v0', binaryMode: BINARY_MODE_COMBINED });

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-execution-order'),
			);
			await userEvent.click(dropdownItems[1]);

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({
					settings: expect.objectContaining({
						executionOrder: 'v1',
						binaryMode: 'separate',
					}),
				}),
			);
		});

		it('should show binary mode warning toast when binary mode changes', async () => {
			workflowDocumentStore.setSettings({ executionOrder: 'v1', binaryMode: BINARY_MODE_COMBINED });

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-execution-order'),
			);
			await userEvent.click(dropdownItems[0]);

			await userEvent.click(getByRole('button', { name: 'Save' }));

			await waitFor(() => {
				expect(toast.showMessage).toHaveBeenCalledWith(
					expect.objectContaining({
						title: 'Execution logic changed',
						type: 'warning',
						duration: 0,
					}),
				);
			});
		});

		it('should not show warning when binary mode does not change', async () => {
			workflowDocumentStore.setSettings({ executionOrder: 'v0', binaryMode: 'separate' });

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			toast.showMessage.mockClear();

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-execution-order'),
			);
			await userEvent.click(dropdownItems[1]);
			await userEvent.click(getByRole('button', { name: 'Save' }));
			await flushPromises();

			expect(toast.showMessage).toHaveBeenCalledTimes(1);
			expect(toast.showMessage).toHaveBeenCalledWith({
				title: 'Workflow settings saved',
				type: 'success',
			});
		});

		it('should disable execution order dropdown when environment is read-only', async () => {
			sourceControlStore.preferences.branchReadOnly = true;

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const executionOrderDropdown = getByTestId('workflow-settings-execution-order');

			expectFieldDisabled(executionOrderDropdown);
		});

		it('should disable execution order dropdown when user has no update permission', async () => {
			workflowsListStore.getWorkflowById.mockImplementation(() => ({
				id: '1',
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'v1',
				isArchived: false,
				nodes: [],
				connections: {},
				createdAt: 1,
				updatedAt: 1,
				versionId: '123',
				scopes: ['workflow:read'],
			}));

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const executionOrderDropdown = getByTestId('workflow-settings-execution-order');

			expectFieldDisabled(executionOrderDropdown);
		});
	});

	describe('Credential Resolver', () => {
		const mockResolvers = [
			{
				id: 'resolver-1',
				name: 'Test Resolver 1',
				type: 'editable-type',
				config: '{}',
				createdAt: new Date(),
				updatedAt: new Date(),
			},
			{
				id: 'resolver-2',
				name: 'Test Resolver 2',
				type: 'editable-type',
				config: '{}',
				createdAt: new Date(),
				updatedAt: new Date(),
			},
			{
				id: SYSTEM_RESOLVER_ID,
				name: 'N8n Resolver',
				type: 'n8n-internal-type',
				config: '{}',
				createdAt: new Date(),
				updatedAt: new Date(),
			},
		];

		const mockResolverTypes = [
			{
				name: 'editable-type',
				displayName: 'Editable Resolver',
				options: [{ name: 'url', type: 'string', displayName: 'URL', default: '' }],
			},
			{
				name: 'n8n-internal-type',
				displayName: 'N8N Resolver',
				options: [],
			},
		];

		beforeEach(() => {
			vi.mocked(restApiClient.getCredentialResolvers).mockResolvedValue(mockResolvers);
			vi.mocked(restApiClient.getCredentialResolverTypes).mockResolvedValue(mockResolverTypes);
			const rbacStore = useRBACStore();
			rbacStore.addGlobalScope('credentialResolver:list');
			rbacStore.addGlobalScope('credentialResolver:create');
			rbacStore.addGlobalScope('credentialResolver:update');
		});

		it('should render credential resolver dropdown', async () => {
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(getByTestId('workflow-settings-credential-resolver')).toBeVisible();
		});

		it('should load credential resolvers on mount', async () => {
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(restApiClient.getCredentialResolvers).toHaveBeenCalled();
			});

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-credential-resolver'),
			);

			expect(dropdownItems).toHaveLength(4);
			expect(dropdownItems[0]).toHaveTextContent('Test Resolver 1');
			expect(dropdownItems[1]).toHaveTextContent('Test Resolver 2');
			expect(dropdownItems[2]).toHaveTextContent('N8n Resolver');
			expect(dropdownItems[3]).toHaveTextContent('Create new resolver');
		});

		it('should show "New" button for creating a new resolver', async () => {
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			await getDropdownItems(getByTestId('workflow-settings-credential-resolver'));
			expect(getByTestId('workflow-settings-credential-resolver-create-new')).toBeInTheDocument();
		});

		it('should keep the create option when the search matches no resolver', async () => {
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const field = getByTestId('workflow-settings-credential-resolver');
			await getDropdownItems(field);
			const input = within(field).getByRole('combobox');
			await userEvent.clear(input);
			await userEvent.type(input, 'Missing resolver');

			await waitFor(() => {
				expect(screen.getAllByRole('option')).toHaveLength(1);
			});
			expect(getByTestId('workflow-settings-credential-resolver-create-new')).toBeInTheDocument();
		});

		it('should show the new resolver after the user creates it', async () => {
			workflowDocumentStore.setSettings({ credentialResolverId: 'resolver-1' });
			const openModalWithData = vi.spyOn(useUIStore(), 'openModalWithData');

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const field = getByTestId('workflow-settings-credential-resolver');
			const input = within(field).getByRole('combobox');
			await waitFor(() => expect(input).toHaveValue('Test Resolver 1'));

			await getDropdownItems(field);
			await userEvent.click(getByTestId('workflow-settings-credential-resolver-create-new'));
			await flushPromises();

			expect(openModalWithData).toHaveBeenCalledWith(
				expect.objectContaining({ name: CREDENTIAL_RESOLVER_EDIT_MODAL_KEY }),
			);
			const { onSave } = openModalWithData.mock.calls[0][0].data as {
				onSave: (id: string) => Promise<void>;
			};
			vi.mocked(restApiClient.getCredentialResolvers).mockResolvedValue([
				...mockResolvers,
				{ ...mockResolvers[0], id: 'resolver-3', name: 'New Resolver' },
			]);
			await onSave('resolver-3');
			await flushPromises();

			// Query again: the field can replace its input element.
			await waitFor(() =>
				expect(
					within(getByTestId('workflow-settings-credential-resolver')).getByRole('combobox'),
				).toHaveValue('New Resolver'),
			);
		});

		it('should close the resolver list on Escape and keep the dialog open', async () => {
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const field = getByTestId('workflow-settings-credential-resolver');
			const input = within(field).getByRole('combobox');
			await getDropdownItems(field);
			await waitFor(() => expect(input).toHaveAttribute('aria-expanded', 'true'));

			await userEvent.keyboard('{Escape}');

			await waitFor(() => expect(input).toHaveAttribute('aria-expanded', 'false'));
			expect(getByTestId('workflow-settings-dialog')).toBeVisible();
		});

		it('should not show "Edit" button when the default n8n system resolver is selected', async () => {
			const { queryByTestId } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(queryByTestId('workflow-settings-credential-resolver-edit')).not.toBeInTheDocument();
			});
		});

		it('should show "Edit" button when an editable resolver is selected', async () => {
			workflowDocumentStore.setSettings({ credentialResolverId: 'resolver-1' });

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(getByTestId('workflow-settings-credential-resolver-edit')).toBeInTheDocument();
			});
		});

		it('should not show "Edit" button when a non-editable resolver is selected', async () => {
			workflowDocumentStore.setSettings({ credentialResolverId: SYSTEM_RESOLVER_ID });

			const { queryByTestId } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(restApiClient.getCredentialResolverTypes).toHaveBeenCalled();
			});

			await waitFor(() => {
				expect(queryByTestId('workflow-settings-credential-resolver-edit')).not.toBeInTheDocument();
			});
		});

		it('should select a resolver from dropdown', async () => {
			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(restApiClient.getCredentialResolvers).toHaveBeenCalled();
			});

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-credential-resolver'),
			);

			expect(dropdownItems).toHaveLength(4);
			expect(dropdownItems[0]).toHaveTextContent('Test Resolver 1');
			expect(dropdownItems[1]).toHaveTextContent('Test Resolver 2');
			expect(dropdownItems[2]).toHaveTextContent('N8n Resolver');
			expect(dropdownItems[3]).toHaveTextContent('Create new resolver');

			await userEvent.click(dropdownItems[0]);
			await flushPromises();

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				'1',
				expect.objectContaining({
					settings: expect.objectContaining({ credentialResolverId: 'resolver-1' }),
				}),
			);
		});

		it('should save workflow with selected resolver', async () => {
			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(restApiClient.getCredentialResolvers).toHaveBeenCalled();
			});

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-credential-resolver'),
			);
			expect(dropdownItems[1]).toHaveTextContent('Test Resolver 2');
			await userEvent.click(dropdownItems[1]);
			await flushPromises();

			await userEvent.click(getByRole('button', { name: 'Save' }));

			const callArgs = workflowsStore.updateWorkflow.mock.calls[0];
			expect(callArgs[0]).toBe('1');
			expect(callArgs[1].settings?.credentialResolverId).toBe('resolver-2');
		});

		it('should save with empty credentialResolverId when resolver is cleared', async () => {
			workflowDocumentStore.setSettings({ credentialResolverId: 'resolver-1' });

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(restApiClient.getCredentialResolvers).toHaveBeenCalled();
			});

			const dropdown = getByTestId('workflow-settings-credential-resolver');
			const input = dropdown.querySelector('input') as HTMLInputElement;

			// Wait for the select to display the selected resolver
			await waitFor(() => {
				expect(input?.value).toBe('Test Resolver 1');
			});

			await userEvent.click(within(dropdown).getByRole('button', { name: 'Clear selection' }));
			await flushPromises();

			// The system resolver is the fallback, so the field shows it after a clear.
			await waitFor(() => {
				expect(
					within(getByTestId('workflow-settings-credential-resolver')).getByRole('combobox'),
				).toHaveValue('N8n Resolver');
			});

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				'1',
				expect.objectContaining({
					settings: expect.objectContaining({ credentialResolverId: '' }),
				}),
			);
		});

		it('keeps keyboard focus in the credential resolver field after a clear', async () => {
			workflowDocumentStore.setSettings({ credentialResolverId: 'resolver-1' });

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const dropdown = getByTestId('workflow-settings-credential-resolver');
			await waitFor(() => {
				expect(within(dropdown).getByRole('combobox')).toHaveValue('Test Resolver 1');
			});

			within(dropdown).getByRole('button', { name: 'Clear selection' }).focus();
			await userEvent.keyboard('{Enter}');
			await flushPromises();

			const combobox = await waitFor(() => {
				const resolver = within(getByTestId('workflow-settings-credential-resolver'));
				const input = resolver.getByRole('combobox', { expanded: false });
				expect(input).toHaveFocus();
				return input;
			});
			expect(combobox).toHaveValue('N8n Resolver');
			expect(combobox).toHaveAttribute('aria-expanded', 'false');
		});

		it('should save with empty credentialResolverId when switching back to the system resolver', async () => {
			workflowDocumentStore.setSettings({ credentialResolverId: 'resolver-1' });

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(restApiClient.getCredentialResolvers).toHaveBeenCalled();
			});

			const dropdownItems = await getDropdownItems(
				getByTestId('workflow-settings-credential-resolver'),
			);
			expect(dropdownItems[2]).toHaveTextContent('N8n Resolver');
			await userEvent.click(dropdownItems[2]);
			await flushPromises();

			await userEvent.click(getByRole('button', { name: 'Save' }));

			// `undefined` would be stripped during serialization and the merge on the backend
			// would keep the old id, so the clear must be sent as an explicit empty string.
			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				'1',
				expect.objectContaining({
					settings: expect.objectContaining({ credentialResolverId: '' }),
				}),
			);
		});

		it('should disable credential resolver dropdown when environment is read-only', async () => {
			sourceControlStore.preferences.branchReadOnly = true;

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const dropdownContainer = getByTestId('workflow-settings-credential-resolver');
			const input = dropdownContainer.querySelector('input');
			expect(input).toBeDisabled();
		});

		it('should disable credential resolver dropdown when user has no update permission', async () => {
			workflowsListStore.getWorkflowById.mockImplementation(() => ({
				id: '1',
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'v1',
				isArchived: false,
				nodes: [],
				connections: {},
				createdAt: 1,
				updatedAt: 1,
				versionId: '123',
				scopes: ['workflow:read'],
			}));

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const dropdownContainer = getByTestId('workflow-settings-credential-resolver');
			const input = dropdownContainer.querySelector('input');
			expect(input).toBeDisabled();
		});

		it('should clear stale credentialResolverId when resolver no longer exists', async () => {
			workflowDocumentStore.setSettings({
				credentialResolverId: 'deleted-resolver-id',
			});

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(restApiClient.getCredentialResolvers).toHaveBeenCalled();
			});

			// The stale ID is cleared and the n8n system resolver is selected as the default.
			const dropdown = getByTestId('workflow-settings-credential-resolver');
			await waitFor(() => {
				expect(dropdown.querySelector('input')).toHaveValue('N8n Resolver');
			});
		});

		it('should default to the n8n system resolver when no resolver is selected', async () => {
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(restApiClient.getCredentialResolvers).toHaveBeenCalled();
			});

			const dropdown = getByTestId('workflow-settings-credential-resolver');
			const input = dropdown.querySelector('input') as HTMLInputElement;
			expect(input.value).toBe('N8n Resolver');
		});
	});

	describe('Credential Resolver RBAC', () => {
		const mockResolvers = [
			{
				id: 'resolver-1',
				name: 'Test Resolver 1',
				type: 'editable-type',
				config: '{}',
				createdAt: new Date(),
				updatedAt: new Date(),
			},
		];

		const mockResolverTypes = [
			{
				name: 'editable-type',
				displayName: 'Editable Resolver',
				options: [{ name: 'url', type: 'string', displayName: 'URL', default: '' }],
			},
		];

		beforeEach(() => {
			vi.mocked(restApiClient.getCredentialResolvers).mockResolvedValue(mockResolvers);
			vi.mocked(restApiClient.getCredentialResolverTypes).mockResolvedValue(mockResolverTypes);
		});

		it('should not show "Create new" button when user lacks credentialResolver:create scope', async () => {
			const rbacStore = useRBACStore();
			rbacStore.addGlobalScope('credentialResolver:list');
			rbacStore.addGlobalScope('credentialResolver:update');

			const { getByTestId, queryByTestId } = createComponent({ pinia });
			await flushPromises();

			await getDropdownItems(getByTestId('workflow-settings-credential-resolver'));
			expect(
				queryByTestId('workflow-settings-credential-resolver-create-new'),
			).not.toBeInTheDocument();
		});

		it('should show "Create new" button when user has credentialResolver:create scope', async () => {
			const rbacStore = useRBACStore();
			rbacStore.addGlobalScope('credentialResolver:list');
			rbacStore.addGlobalScope('credentialResolver:create');

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			await getDropdownItems(getByTestId('workflow-settings-credential-resolver'));
			expect(getByTestId('workflow-settings-credential-resolver-create-new')).toBeInTheDocument();
		});

		it('should not show "Edit" button when user lacks credentialResolver:update scope', async () => {
			workflowDocumentStore.setSettings({ credentialResolverId: 'resolver-1' });
			const rbacStore = useRBACStore();
			rbacStore.addGlobalScope('credentialResolver:list');
			rbacStore.addGlobalScope('credentialResolver:create');

			const { queryByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(queryByTestId('workflow-settings-credential-resolver-edit')).not.toBeInTheDocument();
		});

		it('should show "Edit" button when user has credentialResolver:update scope and editable resolver is selected', async () => {
			workflowDocumentStore.setSettings({ credentialResolverId: 'resolver-1' });
			const rbacStore = useRBACStore();
			rbacStore.addGlobalScope('credentialResolver:list');
			rbacStore.addGlobalScope('credentialResolver:update');

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				expect(getByTestId('workflow-settings-credential-resolver-edit')).toBeInTheDocument();
			});
		});

		it('should not fetch resolvers and should disable dropdown when user lacks credentialResolver:list scope', async () => {
			// No scopes added — user has no credentialResolver:list

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(restApiClient.getCredentialResolvers).not.toHaveBeenCalled();
			expect(restApiClient.getCredentialResolverTypes).not.toHaveBeenCalled();

			const dropdownContainer = getByTestId('workflow-settings-credential-resolver');
			const input = dropdownContainer.querySelector('input');
			expect(input).toBeDisabled();
		});
	});

	describe('Redaction Policy', () => {
		it('should show redaction policy section when licensed but user lacks redaction scopes', async () => {
			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(getByTestId('workflow-settings-redaction-policy')).toBeInTheDocument();
		});

		it('should not render redaction policy when redaction module is inactive', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockImplementation(
				(name: string) => name !== 'redaction',
			);

			const workflowWithRedactionScope = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				scopes: ['workflow:update', 'workflow:enableRedaction', 'workflow:disableRedaction'],
			});
			workflowsListStore.workflowsById = { '1': workflowWithRedactionScope };
			workflowsListStore.getWorkflowById.mockImplementation(() => workflowWithRedactionScope);

			const { queryByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(queryByTestId('workflow-settings-redaction-policy')).not.toBeInTheDocument();
		});

		it('should disable redaction dropdowns when user lacks enableRedaction scope', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const productionCombobox = getByTestId('workflow-settings-redact-production-select');
			const manualCombobox = getByTestId('workflow-settings-redact-manual-select');
			expectFieldDisabled(productionCombobox);
			expectFieldDisabled(manualCombobox);
		});

		it('should render redaction policy when module is active and user has scope', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			const workflowWithRedactionScope = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				scopes: ['workflow:update', 'workflow:enableRedaction', 'workflow:disableRedaction'],
			});
			workflowsListStore.workflowsById = { '1': workflowWithRedactionScope };
			workflowsListStore.getWorkflowById.mockImplementation(() => workflowWithRedactionScope);

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			expect(getByTestId('workflow-settings-redaction-policy')).toBeVisible();
		});

		it('should render two redaction dropdowns with correct options', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);

			settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
			projectsStore.personalProject = mock<Project>({
				scopes: ['workflow:enableRedaction', 'workflow:disableRedaction'],
			});

			const workflowWithRedactionScope = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				scopes: ['workflow:update', 'workflow:enableRedaction', 'workflow:disableRedaction'],
			});
			workflowsListStore.workflowsById = { '1': workflowWithRedactionScope };
			workflowsListStore.getWorkflowById.mockImplementation(() => workflowWithRedactionScope);
			// Seed with production=redact so the manual select is editable (the new
			// workflow-level invariant disables manual when production is default).
			workflowDocumentStore.setSettings({ redactionPolicy: 'non-manual' });

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			const productionItems = await getDropdownItems(
				getByTestId('workflow-settings-redact-production-select'),
			);
			expect(productionItems).toHaveLength(2);
			expect(productionItems[0]).toHaveTextContent('Default - Do not redact');
			expect(productionItems[1]).toHaveTextContent('Redact');

			const manualItems = await getDropdownItems(
				getByTestId('workflow-settings-redact-manual-select'),
			);
			expect(manualItems).toHaveLength(2);
			expect(manualItems[0]).toHaveTextContent('Default - Do not redact');
			expect(manualItems[1]).toHaveTextContent('Redact');
		});

		it('should save redaction policy as non-manual when only production is set to redact', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
			projectsStore.personalProject = mock<Project>({
				scopes: ['workflow:enableRedaction', 'workflow:disableRedaction'],
			});

			const workflowWithRedactionScope = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				scopes: ['workflow:update', 'workflow:enableRedaction', 'workflow:disableRedaction'],
			});
			workflowsListStore.workflowsById = { '1': workflowWithRedactionScope };
			workflowsListStore.getWorkflowById.mockImplementation(() => workflowWithRedactionScope);

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			const productionItems = await getDropdownItems(
				getByTestId('workflow-settings-redact-production-select'),
			);
			expect(productionItems[1]).toHaveTextContent('Redact');
			await userEvent.click(productionItems[1]);
			await flushPromises();

			toast.showError.mockClear();
			await userEvent.click(getByRole('button', { name: 'Save' }));
			expect(toast.showError).not.toHaveBeenCalled();

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({
					settings: expect.objectContaining({ redactionPolicy: 'non-manual' }),
				}),
			);
		});

		it('should save redaction policy as all when both are set to redact', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);

			settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
			projectsStore.personalProject = mock<Project>({
				scopes: ['workflow:enableRedaction', 'workflow:disableRedaction'],
			});

			const workflowWithRedactionScope = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				scopes: ['workflow:update', 'workflow:enableRedaction', 'workflow:disableRedaction'],
			});
			workflowsListStore.workflowsById = { '1': workflowWithRedactionScope };
			workflowsListStore.getWorkflowById.mockImplementation(() => workflowWithRedactionScope);

			const { getByTestId, getByRole } = createComponent({ pinia });
			await flushPromises();

			const productionItems = await getDropdownItems(
				getByTestId('workflow-settings-redact-production-select'),
			);
			expect(productionItems[1]).toHaveTextContent('Redact');
			await userEvent.click(productionItems[1]);
			await flushPromises();

			const manualItems = await getDropdownItems(
				getByTestId('workflow-settings-redact-manual-select'),
			);
			expect(manualItems[1]).toHaveTextContent('Redact');
			await userEvent.click(manualItems[1]);
			await flushPromises();

			await userEvent.click(getByRole('button', { name: 'Save' }));

			expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({
					settings: expect.objectContaining({ redactionPolicy: 'all' }),
				}),
			);
		});

		it('should enable production dropdown when policy is "none" and user has only enableRedaction scope', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);

			settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
			projectsStore.personalProject = mock<Project>({ scopes: ['workflow:enableRedaction'] });

			const workflowEnableOnly = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				scopes: ['workflow:update', 'workflow:enableRedaction'],
			});
			workflowsListStore.workflowsById = { '1': workflowEnableOnly };
			workflowsListStore.getWorkflowById.mockImplementation(() => workflowEnableOnly);

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			// Current policy is 'none' (default), so enabling = requires enableRedaction → unlocked
			const productionCombobox = getByTestId('workflow-settings-redact-production-select');
			expectFieldDisabled(productionCombobox, false);

			// Manual select stays disabled until production is set to redact (workflow-level invariant).
			const manualCombobox = getByTestId('workflow-settings-redact-manual-select');
			expectFieldDisabled(manualCombobox);
		});

		it('should disable dropdowns when policy is active and user has only enableRedaction scope', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;

			// Current policy is 'all' so both dropdowns show 'redact' state.
			// Switching to 'default' = disabling → requires disableRedaction (not granted).
			workflowDocumentStore.setSettings({ redactionPolicy: 'all' });

			const workflowEnableOnly = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				scopes: ['workflow:update', 'workflow:enableRedaction'],
			});
			workflowsListStore.workflowsById = { '1': workflowEnableOnly };
			workflowsListStore.getWorkflowById.mockImplementation(() => workflowEnableOnly);

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			await waitFor(() => {
				const productionCombobox = getByTestId('workflow-settings-redact-production-select');
				expectFieldDisabled(productionCombobox);
			});

			const manualCombobox = getByTestId('workflow-settings-redact-manual-select');
			expectFieldDisabled(manualCombobox);
		});

		it('should disable production redaction select and force "Redact" when dynamic credentials are configured', async () => {
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.mocked(restApiClient.getCredentialResolvers).mockResolvedValue([
				{
					id: 'resolver-1',
					name: 'Test Resolver 1',
					type: 'editable-type',
					config: '{}',
					createdAt: new Date(),
					updatedAt: new Date(),
				},
			]);
			vi.mocked(restApiClient.getCredentialResolverTypes).mockResolvedValue([
				{ name: 'editable-type', displayName: 'Editable', options: [] },
			]);
			const rbacStore = useRBACStore();
			rbacStore.addGlobalScope('credentialResolver:list');

			const workflowWithRedactionScope = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				scopes: ['workflow:update', 'workflow:enableRedaction', 'workflow:disableRedaction'],
			});
			workflowsListStore.workflowsById = { '1': workflowWithRedactionScope };
			workflowsListStore.getWorkflowById.mockImplementation(() => workflowWithRedactionScope);

			workflowDocumentStore.setSettings({ credentialResolverId: 'resolver-1' });

			const { getByTestId } = createComponent({ pinia });
			await flushPromises();

			// Verify the credential resolver dropdown shows the selected resolver
			await waitFor(() => {
				const resolverDropdown = getByTestId('workflow-settings-credential-resolver');
				const resolverInput = resolverDropdown.querySelector('input') as HTMLInputElement;
				expect(resolverInput.value).toBe('Test Resolver 1');
			});

			const productionSelect = getByTestId('workflow-settings-redact-production-select');
			expectFieldDisabled(productionSelect);
		});

		describe('manual requires production', () => {
			const setUpManualRequiresProduction = (params: {
				redactionPolicy: 'none' | 'non-manual' | 'manual-only' | 'all';
			}) => {
				vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
				settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
				projectsStore.personalProject = mock<Project>({
					scopes: ['workflow:enableRedaction', 'workflow:disableRedaction'],
				});
				const workflow = createTestWorkflow({
					id: '1',
					name: 'Test Workflow',
					active: true,
					scopes: ['workflow:update', 'workflow:enableRedaction', 'workflow:disableRedaction'],
				});
				workflowsListStore.workflowsById = { '1': workflow };
				workflowsListStore.getWorkflowById.mockImplementation(() => workflow);
				workflowDocumentStore.setSettings({ redactionPolicy: params.redactionPolicy });
			};

			it('disables manual select when production is not redacted', async () => {
				setUpManualRequiresProduction({ redactionPolicy: 'none' });

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();

				const manualCombobox = getByTestId('workflow-settings-redact-manual-select');
				expectFieldDisabled(manualCombobox);
			});

			it('keeps manual select enabled when production is set to redact', async () => {
				setUpManualRequiresProduction({ redactionPolicy: 'non-manual' });

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();

				const manualCombobox = getByTestId('workflow-settings-redact-manual-select');
				expectFieldDisabled(manualCombobox, false);
			});

			it('coerces manual back to default when production drops to default and persists redactionPolicy: none on save', async () => {
				setUpManualRequiresProduction({ redactionPolicy: 'all' });

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				// Sanity check: both selects start as "Redact"
				const manualSelect = getByTestId('workflow-settings-redact-manual-select');
				expect(manualSelect).toHaveTextContent('Redact');

				const productionItems = await getDropdownItems(
					getByTestId('workflow-settings-redact-production-select'),
				);
				expect(productionItems[0]).toHaveTextContent('Default - Do not redact');
				await userEvent.click(productionItems[0]);
				await flushPromises();

				// Manual select should have visibly reset to "Default - Do not redact"
				expect(manualSelect).toHaveTextContent('Default - Do not redact');

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'none' }),
					}),
				);
			});

			it('disables manual select independently of license, permission, and enforcement gates', async () => {
				setUpManualRequiresProduction({ redactionPolicy: 'none' });

				const { getByTestId, queryByTestId } = createComponent({ pinia });
				await flushPromises();

				// No other lock is in play.
				expect(queryByTestId('workflow-settings-redaction-floor-lock')).not.toBeInTheDocument();

				const manualCombobox = getByTestId('workflow-settings-redact-manual-select');
				expectFieldDisabled(manualCombobox);
			});

			// IAM-1852: RedactionContextHook upgrades stored manual-only policies to redact both channels.
			it('shows production as redacted and keeps manual editable for a stored manual-only policy', async () => {
				setUpManualRequiresProduction({ redactionPolicy: 'manual-only' });

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();

				const productionSelect = getByTestId('workflow-settings-redact-production-select');
				const manualSelect = getByTestId('workflow-settings-redact-manual-select');

				expect(productionSelect).toHaveTextContent('Redact');
				expect(manualSelect).toHaveTextContent('Redact');
				expectFieldDisabled(productionSelect, false);
				expectFieldDisabled(manualSelect, false);
			});

			// IAM-1852: Authorized users must be able to clear a stored manual-only policy to none in one save.
			it('clears a stored manual-only policy to none in one save when production is set to default', async () => {
				setUpManualRequiresProduction({ redactionPolicy: 'manual-only' });

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				const manualSelect = getByTestId('workflow-settings-redact-manual-select');

				const productionItems = await getDropdownItems(
					getByTestId('workflow-settings-redact-production-select'),
				);
				expect(productionItems[0]).toHaveTextContent('Default - Do not redact');
				await userEvent.click(productionItems[0]);
				await flushPromises();

				// Query the manual select before Save, because Save closes the modal.
				expect(manualSelect).toHaveTextContent('Default - Do not redact');

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'none' }),
					}),
				);
			});

			it('preserves a stored manual-only policy when saved without redaction changes', async () => {
				setUpManualRequiresProduction({ redactionPolicy: 'manual-only' });

				const { getByRole } = createComponent({ pinia });
				await flushPromises();

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'manual-only' }),
					}),
				);
			});

			it('saves non-manual when only manual is set to default for a stored manual-only policy', async () => {
				setUpManualRequiresProduction({ redactionPolicy: 'manual-only' });

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				const manualItems = await getDropdownItems(
					getByTestId('workflow-settings-redact-manual-select'),
				);
				expect(manualItems[0]).toHaveTextContent('Default - Do not redact');
				await userEvent.click(manualItems[0]);
				await flushPromises();

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'non-manual' }),
					}),
				);
			});

			it('disables both selects for a stored manual-only policy when user lacks disableRedaction scope', async () => {
				setUpManualRequiresProduction({ redactionPolicy: 'manual-only' });
				projectsStore.personalProject = mock<Project>({ scopes: ['workflow:enableRedaction'] });

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				expectFieldDisabled(getByTestId('workflow-settings-redact-production-select'));
				expectFieldDisabled(getByTestId('workflow-settings-redact-manual-select'));

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'manual-only' }),
					}),
				);
			});
		});

		describe('redact caller executions', () => {
			const setUp = (params: {
				redactionPolicy: 'none' | 'all';
				redactCallerExecutions?: boolean;
				scopes?: Scope[];
				licensed?: boolean;
			}) => {
				const scopes = params.scopes ?? ['workflow:enableRedaction', 'workflow:disableRedaction'];
				vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
				settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] =
					params.licensed ?? true;
				projectsStore.personalProject = mock<Project>({ scopes });
				const workflow = createTestWorkflow({
					id: '1',
					name: 'Test Workflow',
					active: true,
					scopes: ['workflow:update', ...scopes],
				});
				workflowsListStore.workflowsById = { '1': workflow };
				workflowsListStore.getWorkflowById.mockImplementation(() => workflow);
				workflowDocumentStore.setSettings({
					redactionPolicy: params.redactionPolicy,
					...(params.redactCallerExecutions !== undefined && {
						redactCallerExecutions: params.redactCallerExecutions,
					}),
				});
			};

			it('is hidden when the workflow redacts no channel', async () => {
				setUp({ redactionPolicy: 'none' });

				const { queryByTestId } = createComponent({ pinia });
				await flushPromises();

				expect(
					queryByTestId('workflow-settings-redact-caller-executions-row'),
				).not.toBeInTheDocument();
			});

			it('is on by default when the workflow redacts a channel', async () => {
				setUp({ redactionPolicy: 'all' });

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();

				const toggle = getByTestId('workflow-settings-redact-caller-executions');
				expect(toggle).toHaveAttribute('aria-checked', 'true');
				expect(toggle).toBeEnabled();
			});

			it('saves redactCallerExecutions as false when the user turns it off', async () => {
				setUp({ redactionPolicy: 'all' });

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				await userEvent.click(getByTestId('workflow-settings-redact-caller-executions'));
				await userEvent.click(getByRole('button', { name: 'Save' }));

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({
							redactionPolicy: 'all',
							redactCallerExecutions: false,
						}),
					}),
				);
			});

			it('is disabled when it is on and the user lacks the disableRedaction scope', async () => {
				setUp({ redactionPolicy: 'all', scopes: ['workflow:enableRedaction'] });

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();

				expect(getByTestId('workflow-settings-redact-caller-executions')).toBeDisabled();
			});

			it('is disabled when it is off and the user lacks the enableRedaction scope', async () => {
				setUp({
					redactionPolicy: 'all',
					redactCallerExecutions: false,
					scopes: ['workflow:disableRedaction'],
				});

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();

				const toggle = getByTestId('workflow-settings-redact-caller-executions');
				expect(toggle).toHaveAttribute('aria-checked', 'false');
				expect(toggle).toBeDisabled();
			});

			it('is disabled without the data redaction license', async () => {
				setUp({ redactionPolicy: 'all', licensed: false });

				const { getByTestId } = createComponent({ pinia });
				await flushPromises();

				expect(getByTestId('workflow-settings-redact-caller-executions')).toBeDisabled();
			});

			it.each([
				{
					label: 'turn-off with only disableRedaction',
					initial: true,
					scopes: ['workflow:disableRedaction'] as Scope[],
				},
				{
					label: 'turn-on with only enableRedaction',
					initial: false,
					scopes: ['workflow:enableRedaction'] as Scope[],
				},
			])(
				'keeps the switch enabled after an unsaved $label so the user can revert before saving',
				async ({ initial, scopes }) => {
					setUp({
						redactionPolicy: 'all',
						redactCallerExecutions: initial,
						scopes,
					});

					const { getByTestId, getByRole } = createComponent({ pinia });
					await flushPromises();

					const toggle = getByTestId('workflow-settings-redact-caller-executions');
					expect(toggle).toHaveAttribute('aria-checked', String(initial));
					expect(toggle).toBeEnabled();

					await userEvent.click(toggle);
					expect(toggle).toHaveAttribute('aria-checked', String(!initial));
					expect(toggle).toBeEnabled();

					await userEvent.click(toggle);
					expect(toggle).toHaveAttribute('aria-checked', String(initial));

					await userEvent.click(getByRole('button', { name: 'Save' }));
					expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
						expect.any(String),
						expect.objectContaining({
							settings: expect.objectContaining({
								redactCallerExecutions: initial,
							}),
						}),
					);
				},
			);
		});

		describe('instance floor', () => {
			const setUpFloor = (params: {
				floor: 'off' | 'production' | 'all';
				hasUpdatePermission?: boolean;
				redactionPolicy?: 'none' | 'non-manual' | 'manual-only' | 'all';
			}) => {
				vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
				settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
				getSecuritySettings.mockResolvedValue({
					...DEFAULT_SECURITY_SETTINGS,
					redactionEnforcement: { floor: params.floor },
				});

				const hasPermission = params.hasUpdatePermission ?? true;
				const scopes = (
					hasPermission
						? ['workflow:update', 'workflow:enableRedaction', 'workflow:disableRedaction']
						: ['workflow:update']
				) as Array<'workflow:update' | 'workflow:enableRedaction' | 'workflow:disableRedaction'>;
				projectsStore.personalProject = mock<Project>({
					scopes: hasPermission ? ['workflow:enableRedaction', 'workflow:disableRedaction'] : [],
				});
				const workflow = createTestWorkflow({
					id: '1',
					name: 'Test Workflow',
					active: true,
					scopes,
				});
				workflowsListStore.workflowsById = { '1': workflow };
				workflowsListStore.getWorkflowById.mockImplementation(() => workflow);

				if (params.redactionPolicy) {
					workflowDocumentStore.setSettings({ redactionPolicy: params.redactionPolicy });
				}
			};

			it('locks production select with floor copy under floor "production"; manual stays editable', async () => {
				setUpFloor({ floor: 'production', redactionPolicy: 'none' });

				const { getByTestId, getAllByTestId } = createComponent({ pinia });
				await flushPromises();

				const productionInput = getByTestId('workflow-settings-redact-production-select');
				expectFieldDisabled(productionInput);
				expect(productionInput).toHaveTextContent('Redact');

				const floorIcons = getAllByTestId('workflow-settings-redaction-floor-lock');
				expect(floorIcons).toHaveLength(1);

				// Production was coerced to 'redact', so the IAM-697 rule no longer blocks the manual select.
				const manualInput = getByTestId('workflow-settings-redact-manual-select');
				expectFieldDisabled(manualInput, false);
			});

			it('locks both selects with floor copy under floor "all"', async () => {
				setUpFloor({ floor: 'all', redactionPolicy: 'none' });

				const { getByTestId, getAllByTestId } = createComponent({ pinia });
				await flushPromises();

				const productionInput = getByTestId('workflow-settings-redact-production-select');
				const manualInput = getByTestId('workflow-settings-redact-manual-select');
				expectFieldDisabled(productionInput);
				expectFieldDisabled(manualInput);
				expect(productionInput).toHaveTextContent('Redact');
				expect(manualInput).toHaveTextContent('Redact');

				expect(getAllByTestId('workflow-settings-redaction-floor-lock')).toHaveLength(2);
			});

			it('leaves both selects editable under floor "off"', async () => {
				setUpFloor({ floor: 'off', redactionPolicy: 'non-manual' });

				const { getByTestId, queryByTestId } = createComponent({ pinia });
				await flushPromises();

				const productionInput = getByTestId('workflow-settings-redact-production-select');
				const manualInput = getByTestId('workflow-settings-redact-manual-select');
				expectFieldDisabled(productionInput, false);
				expectFieldDisabled(manualInput, false);
				expect(queryByTestId('workflow-settings-redaction-floor-lock')).not.toBeInTheDocument();
				expect(getSecuritySettings).toHaveBeenCalled();
			});

			it('does not fetch the instance floor when DataRedaction is not licensed', async () => {
				setUpFloor({ floor: 'all', redactionPolicy: 'non-manual' });
				settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = false;

				createComponent({ pinia });
				await flushPromises();

				// Gating the fetch on the license avoids a guaranteed-403 request for
				// non-enterprise instances.
				expect(getSecuritySettings).not.toHaveBeenCalled();
			});

			it('keeps manual select enabled under floor "production" (production coerced to redact)', async () => {
				setUpFloor({ floor: 'production', redactionPolicy: 'none' });

				const { getByTestId, queryByText } = createComponent({ pinia });
				await flushPromises();

				const manualInput = getByTestId('workflow-settings-redact-manual-select');
				expectFieldDisabled(manualInput, false);
				// IAM-697 hint must not be shown — production is forced to redact.
				expect(
					queryByText(
						'Manual execution data can only be redacted when production execution data is also redacted.',
					),
				).not.toBeInTheDocument();
			});

			it('shows the floor lock on manual (not the IAM-697 hint) when floor "all" and policy "none"', async () => {
				setUpFloor({ floor: 'all', redactionPolicy: 'none' });

				const { getAllByTestId, queryByText } = createComponent({ pinia });
				await flushPromises();

				expect(getAllByTestId('workflow-settings-redaction-floor-lock')).toHaveLength(2);
				expect(
					queryByText(
						'Manual execution data can only be redacted when production execution data is also redacted.',
					),
				).not.toBeInTheDocument();
			});

			it('does not persist the floor-coerced production value when the user made no redaction change under floor "production"', async () => {
				setUpFloor({ floor: 'production', redactionPolicy: 'none' });

				const { getByRole } = createComponent({ pinia });
				await flushPromises();

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				// The floor coerces the production select to "Redact" for display only — the workflow's
				// own stored policy must be preserved, not overwritten with the floor's value. (ENT-35)
				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'none' }),
					}),
				);
			});

			it('does not persist the floor-coerced values when the user made no redaction change under floor "all"', async () => {
				setUpFloor({ floor: 'all', redactionPolicy: 'none' });

				const { getByRole } = createComponent({ pinia });
				await flushPromises();

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'none' }),
					}),
				);
			});

			it('persists "all" when the user genuinely enables manual redaction under floor "production"', async () => {
				setUpFloor({ floor: 'production', redactionPolicy: 'none' });

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				// Production is floor-locked to "Redact"; manual stays editable. Turning manual on
				// implies production (IAM-697), so the genuine, intended save is "all".
				const manualSelect = getByTestId('workflow-settings-redact-manual-select');
				const manualItems = await getDropdownItems(manualSelect);
				const redactOption = Array.from(manualItems).find((item) =>
					item.textContent?.includes('Redact'),
				);
				if (!redactOption) throw new Error('Redact option is not in the list');
				await userEvent.click(redactOption);
				await flushPromises();

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'all' }),
					}),
				);
			});

			it('preserves an existing stricter stored policy on save under floor "production"', async () => {
				setUpFloor({ floor: 'production', redactionPolicy: 'non-manual' });

				const { getByRole } = createComponent({ pinia });
				await flushPromises();

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'non-manual' }),
					}),
				);
			});

			it('fails open when getSecuritySettings rejects (no floor lock, selects editable)', async () => {
				setUpFloor({ floor: 'production', redactionPolicy: 'non-manual' });
				// Override the resolved mock with a rejection — the component must swallow the error
				// and leave instanceRedactionFloor at its default 'off'.
				getSecuritySettings.mockRejectedValueOnce(new Error('Network error'));

				const { getByTestId, queryByTestId } = createComponent({ pinia });
				await flushPromises();

				const productionInput = getByTestId('workflow-settings-redact-production-select');
				const manualInput = getByTestId('workflow-settings-redact-manual-select');
				expectFieldDisabled(productionInput, false);
				expectFieldDisabled(manualInput, false);
				expect(queryByTestId('workflow-settings-redaction-floor-lock')).not.toBeInTheDocument();
			});

			it('keeps the permission lock active under floor "off" (no floor lock applies)', async () => {
				setUpFloor({
					floor: 'off',
					hasUpdatePermission: false,
					redactionPolicy: 'all',
				});

				const { getByTestId, queryByTestId } = createComponent({ pinia });
				await flushPromises();

				const productionInput = getByTestId('workflow-settings-redact-production-select');
				const manualInput = getByTestId('workflow-settings-redact-manual-select');
				expectFieldDisabled(productionInput);
				expectFieldDisabled(manualInput);

				// No floor-lock indicator under floor "off" (the lock comes from missing permission).
				expect(queryByTestId('workflow-settings-redaction-floor-lock')).not.toBeInTheDocument();
			});

			it('preserves a stored manual-only policy and locks production under floor "production"', async () => {
				setUpFloor({ floor: 'production', redactionPolicy: 'manual-only' });

				const { getByTestId, getAllByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				const productionSelect = getByTestId('workflow-settings-redact-production-select');
				const manualSelect = getByTestId('workflow-settings-redact-manual-select');

				expect(productionSelect).toHaveTextContent('Redact');
				expect(manualSelect).toHaveTextContent('Redact');
				expectFieldDisabled(productionSelect);
				expectFieldDisabled(manualSelect, false);
				expect(getAllByTestId('workflow-settings-redaction-floor-lock')).toHaveLength(1);

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'manual-only' }),
					}),
				);
			});

			it('persists "non-manual" when manual is set to default for a stored manual-only policy under floor "production"', async () => {
				setUpFloor({ floor: 'production', redactionPolicy: 'manual-only' });

				const { getByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				const manualItems = await getDropdownItems(
					getByTestId('workflow-settings-redact-manual-select'),
				);
				expect(manualItems[0]).toHaveTextContent('Default - Do not redact');
				await userEvent.click(manualItems[0]);
				await flushPromises();

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'non-manual' }),
					}),
				);
			});

			it('preserves a stored manual-only policy and locks both selects under floor "all"', async () => {
				setUpFloor({ floor: 'all', redactionPolicy: 'manual-only' });

				const { getByTestId, getAllByTestId, getByRole } = createComponent({ pinia });
				await flushPromises();

				const productionSelect = getByTestId('workflow-settings-redact-production-select');
				const manualSelect = getByTestId('workflow-settings-redact-manual-select');

				expect(productionSelect).toHaveTextContent('Redact');
				expect(manualSelect).toHaveTextContent('Redact');
				expectFieldDisabled(productionSelect);
				expectFieldDisabled(manualSelect);
				expect(getAllByTestId('workflow-settings-redaction-floor-lock')).toHaveLength(2);

				toast.showError.mockClear();
				await userEvent.click(getByRole('button', { name: 'Save' }));
				expect(toast.showError).not.toHaveBeenCalled();

				expect(workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					expect.any(String),
					expect.objectContaining({
						settings: expect.objectContaining({ redactionPolicy: 'manual-only' }),
					}),
				);
			});
		});
	});
});
