import { reactive } from 'vue';
import userEvent from '@testing-library/user-event';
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

const FLOOR_NOTICE = "This option is enforced by your instance's redaction policy.";
const PERMISSION_NOTICE = "You don't have permission to change data redaction settings.";
const REQUIRES_PRODUCTION_NOTICE =
	'Manual execution data can only be redacted when production execution data is also redacted.';
const DYNAMIC_CREDENTIALS_HINT =
	'Prod. execution data is always redacted in workflows that use end-user credentials.';

type Setup = {
	workflowScopes?: Scope[];
	projectScopes?: Scope[];
	floor?: RedactionFloor;
	dynamicCredentials?: boolean;
	redactionPolicy?: 'none' | 'non-manual';
};

describe('WorkflowSettings redaction notices', () => {
	let context: WorkflowSettingsTestContext;

	afterEach(() => {
		vi.clearAllMocks();
	});

	async function renderRedactionSettings({
		workflowScopes = ['workflow:update'],
		projectScopes = ['workflow:enableRedaction', 'workflow:disableRedaction'],
		floor = 'off',
		dynamicCredentials = false,
		redactionPolicy = 'non-manual',
	}: Setup = {}) {
		context = setupWorkflowSettingsTest({
			activeModules: ['redaction', 'dynamic-credentials'],
			scopes: workflowScopes,
		});
		const { settingsStore, projectsStore, workflowDocumentStore } = context;

		settingsStore.settings.enterprise[EnterpriseEditionFeature.DataRedaction] = true;
		settingsStore.settings.envFeatureFlags = { N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true };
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

	function getLabelColumn(rendered: RenderResult, testId: string) {
		const labelColumn = getFormControl(rendered, testId).closest('.el-col')?.previousElementSibling;
		if (!labelColumn) throw new Error(`No label column found for "${testId}"`);
		return labelColumn;
	}

	function hasLockIcon(rendered: RenderResult, testId: string) {
		return getLabelColumn(rendered, testId).querySelector('[data-icon="lock"]') !== null;
	}

	async function hoverToSeeTooltip(rendered: RenderResult, testId: string, text: string) {
		await userEvent.hover(getFormControl(rendered, testId));
		// Tooltip text renders twice: the visible copy and a screen-reader copy.
		expect((await rendered.findAllByText(text, { exact: false })).length).toBeGreaterThan(0);
	}

	describe('lock icon', () => {
		it.each<{ reason: string; setup: Setup; production: boolean; manual: boolean }>([
			{
				reason: 'the instance floor locks production data',
				setup: { floor: 'production' },
				production: true,
				manual: false,
			},
			{
				reason: 'the instance floor locks all data',
				setup: { floor: 'all' },
				production: true,
				manual: true,
			},
			{
				reason: 'the user lacks the redaction permission',
				setup: { projectScopes: [] },
				production: true,
				manual: true,
			},
		])('shows on the locked rows when $reason', async ({ setup, production, manual }) => {
			const rendered = await renderRedactionSettings(setup);

			expect(hasLockIcon(rendered, PRODUCTION_SELECT)).toBe(production);
			expect(hasLockIcon(rendered, MANUAL_SELECT)).toBe(manual);
		});

		it('does not show on a row that is disabled only for a missing workflow:update', async () => {
			const rendered = await renderRedactionSettings({ workflowScopes: ['workflow:read'] });

			expect(getFormControl(rendered, PRODUCTION_SELECT)).toBeDisabled();
			expect(hasLockIcon(rendered, PRODUCTION_SELECT)).toBe(false);
			expect(hasLockIcon(rendered, MANUAL_SELECT)).toBe(false);
			expect(hasLockIcon(rendered, CALLER_SWITCH)).toBe(false);
		});

		it('does not show on the manual row while production is not redacted', async () => {
			const rendered = await renderRedactionSettings({ redactionPolicy: 'none' });

			expect(getFormControl(rendered, MANUAL_SELECT)).toBeDisabled();
			expect(hasLockIcon(rendered, MANUAL_SELECT)).toBe(false);
		});

		it('shows on the caller row when the user lacks the redaction permission', async () => {
			const rendered = await renderRedactionSettings({ projectScopes: [] });

			expect(hasLockIcon(rendered, CALLER_SWITCH)).toBe(true);
		});
	});

	describe('tooltips and hints', () => {
		it('explains the instance floor on a floor-locked select', async () => {
			const rendered = await renderRedactionSettings({ floor: 'production' });

			await hoverToSeeTooltip(rendered, PRODUCTION_SELECT, FLOOR_NOTICE);
		});

		it('explains the missing redaction permission on a permission-locked select', async () => {
			const rendered = await renderRedactionSettings({ projectScopes: [] });

			await hoverToSeeTooltip(rendered, PRODUCTION_SELECT, PERMISSION_NOTICE);
		});

		it('explains that manual redaction requires production redaction', async () => {
			const rendered = await renderRedactionSettings({ redactionPolicy: 'none' });

			await hoverToSeeTooltip(rendered, MANUAL_SELECT, REQUIRES_PRODUCTION_NOTICE);
		});

		it('shows no tooltip on a select that is disabled only for a missing workflow:update', async () => {
			const rendered = await renderRedactionSettings({ workflowScopes: ['workflow:read'] });

			await userEvent.hover(getFormControl(rendered, PRODUCTION_SELECT));
			await flushPromises();

			expect(rendered.queryAllByText(FLOOR_NOTICE, { exact: false })).toHaveLength(0);
			expect(rendered.queryAllByText(PERMISSION_NOTICE, { exact: false })).toHaveLength(0);
		});

		it('keeps the dynamic credentials hint while the production select is disabled', async () => {
			const rendered = await renderRedactionSettings({ dynamicCredentials: true });

			expect(getFormControl(rendered, PRODUCTION_SELECT)).toBeDisabled();
			expect(rendered.getByText(DYNAMIC_CREDENTIALS_HINT)).toBeInTheDocument();
		});

		it('shows no dynamic credentials hint for a workflow without a credential resolver', async () => {
			const rendered = await renderRedactionSettings();

			expect(rendered.queryByText(DYNAMIC_CREDENTIALS_HINT)).not.toBeInTheDocument();
		});
	});
});
