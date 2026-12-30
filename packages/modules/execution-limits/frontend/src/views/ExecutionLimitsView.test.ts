import { useToast } from '@n8n/composables/useToast';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	createComponentRenderer,
	defaultSettings,
	waitAllPromises,
} from '@n8n/frontend-test-utils';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { fireEvent, waitFor } from '@testing-library/vue';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import {
	EXECUTION_LIMITS_INSTANCE_VIEW,
	EXECUTION_LIMITS_MODULE_ID,
	EXECUTION_LIMITS_PROJECT_POLICIES_ENV_FLAG,
	EXECUTION_LIMITS_READ_SCOPE,
} from '../execution-limits.constants';
import { useInstanceLimitStore } from '../instance/instance-limit.store';
import ExecutionLimitsView from './ExecutionLimitsView.vue';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ push }),
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/rest-api-client')>()),
	makeRestApiRequest: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => {
	const showError = vi.fn();
	return { useToast: () => ({ showError }) };
});

const renderView = createComponentRenderer(ExecutionLimitsView);

function openProjectPolicies(pinia: ReturnType<typeof createPinia>) {
	const settingsStore = useSettingsStore(pinia);
	settingsStore.settings.activeModules = [EXECUTION_LIMITS_MODULE_ID];
	settingsStore.settings.enterprise = { ...defaultSettings.enterprise, executionLimits: true };
	settingsStore.settings.envFeatureFlags = {
		[EXECUTION_LIMITS_PROJECT_POLICIES_ENV_FLAG]: 'true',
	};
	useRBACStore(pinia).setGlobalScopes([EXECUTION_LIMITS_READ_SCOPE]);
}

function policiesRequests() {
	return vi
		.mocked(makeRestApiRequest)
		.mock.calls.filter(([, , endpoint]) => endpoint === '/execution-limits/policies');
}

describe('ExecutionLimitsView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(makeRestApiRequest).mockResolvedValue({ periodUnit: 'month', maxExecutions: 1000 });
		const previousTitle = document.title;
		onTestFinished(() => {
			document.title = previousTitle;
		});
	});

	it('shows the workflow limits introduction with a docs link', async () => {
		document.title = 'Previous page';
		const { getByRole, getByText, getByTestId } = renderView({ pinia: createPinia() });
		await waitAllPromises();

		expect(getByRole('heading', { name: 'Workflow limits' })).toBeInTheDocument();
		expect(getByTestId('execution-limits-preview-badge')).toHaveTextContent('Preview');
		expect(
			getByText(
				'Set workflow limits for the instance, and for the projects you assign a policy to.',
			),
		).toBeInTheDocument();
		expect(getByTestId('settings-page-header-docs')).toHaveAttribute(
			'href',
			'https://docs.n8n.io/administer/policies-and-limits/limit-workflow-executions',
		);
		expect(document.title).toBe('Workflow limits - n8n');
	});

	it('shows the instance policy card with the limit from the server', async () => {
		const { getByTestId } = renderView({ pinia: createPinia() });

		await waitFor(() => expect(getByTestId('limit-policy-card')).toBeInTheDocument());
		expect(getByTestId('limit-policy-card-title')).toHaveTextContent('Instance policy');
		expect(getByTestId('instance-policy-badge')).toHaveTextContent('Applies to all');
		expect(getByTestId('limit-policy-card-description')).toHaveTextContent(
			'One limit on total executions across the whole instance.',
		);
		expect(getByTestId('limit-policy-card')).toHaveTextContent('1k/mo');
	});

	it('shows the limit that the instance page saved', async () => {
		const pinia = createPinia();
		const { getByTestId } = renderView({ pinia });
		await waitFor(() => expect(getByTestId('limit-policy-card')).toHaveTextContent('1k/mo'));

		vi.mocked(makeRestApiRequest).mockResolvedValueOnce({
			periodUnit: 'week',
			maxExecutions: 2000,
		});
		await useInstanceLimitStore(pinia).updateInstanceLimit({
			periodUnit: 'week',
			maxExecutions: 2000,
		});

		await waitFor(() => expect(getByTestId('limit-policy-card')).toHaveTextContent('2k/wk'));
	});

	it('shows the API error in a toast when the instance limit cannot be loaded', async () => {
		const error = new Error('Network error');
		vi.mocked(makeRestApiRequest).mockRejectedValue(error);
		const { queryByTestId } = renderView({ pinia: createPinia() });

		await waitFor(() =>
			expect(useToast().showError).toHaveBeenCalledExactlyOnceWith(
				error,
				'Could not load the instance limits',
			),
		);
		expect(queryByTestId('limit-policy-card')).not.toBeInTheDocument();
	});

	it('links the instance policy card to the instance page', async () => {
		const router = createRouter({
			history: createMemoryHistory(),
			routes: [
				{
					path: '/instance',
					name: EXECUTION_LIMITS_INSTANCE_VIEW,
					component: { template: '<div />' },
				},
			],
		});
		const { findByRole } = renderView({
			pinia: createPinia(),
			global: { plugins: [router], stubs: { RouterLink: false } },
		});

		expect(await findByRole('link', { name: 'Instance policy' })).toHaveAttribute(
			'href',
			'/instance',
		);
	});

	it('includes the release channel suffix in the document title on non-stable channels', async () => {
		const pinia = createPinia();
		const settingsStore = useSettingsStore(pinia);
		settingsStore.settings.releaseChannel = 'beta';
		renderView({ pinia });
		await waitAllPromises();

		expect(document.title).toBe('Workflow limits - n8n[BETA]');
	});

	it('shows the Project policies section when project policies are readable', async () => {
		vi.mocked(makeRestApiRequest).mockImplementation(async (_context, _method, endpoint) =>
			endpoint === '/execution-limits/policies'
				? { data: [], nextCursor: null }
				: { periodUnit: 'month', maxExecutions: 1000 },
		);
		const pinia = createPinia();
		openProjectPolicies(pinia);
		const { findByRole } = renderView({ pinia });

		expect(await findByRole('heading', { name: 'Project policies' })).toBeInTheDocument();
		expect(policiesRequests()).toHaveLength(1);
	});

	it('hides the Project policies section and sends no policy request when the project policies flag is off', async () => {
		const pinia = createPinia();
		openProjectPolicies(pinia);
		useSettingsStore(pinia).settings.envFeatureFlags = {};
		const { queryByRole } = renderView({ pinia });
		await waitAllPromises();

		expect(queryByRole('heading', { name: 'Project policies' })).not.toBeInTheDocument();
		expect(queryByRole('button', { name: 'Create policy' })).not.toBeInTheDocument();
		expect(policiesRequests()).toHaveLength(0);
	});

	it('returns to the Policies page when the back button is clicked', async () => {
		const { getByRole } = renderView({ pinia: createPinia() });

		await fireEvent.click(getByRole('button', { name: 'Policies' }));

		expect(push).toHaveBeenCalledExactlyOnceWith({ name: VIEWS.SECURITY_SETTINGS });
	});
});
