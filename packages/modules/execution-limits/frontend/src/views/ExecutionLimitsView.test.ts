import { useToast } from '@n8n/composables/useToast';
import { VIEWS } from '@n8n/frontend-constants/views';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { fireEvent, waitFor } from '@testing-library/vue';
import { createPinia } from 'pinia';
import { EXECUTION_LIMITS_INSTANCE_VIEW } from '../execution-limits.constants';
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

	it('opens the instance page when the instance policy card is clicked', async () => {
		const { getByTestId } = renderView({ pinia: createPinia() });
		await waitFor(() => expect(getByTestId('limit-policy-card')).toBeInTheDocument());

		await fireEvent.click(getByTestId('limit-policy-card'));

		expect(push).toHaveBeenCalledExactlyOnceWith({ name: EXECUTION_LIMITS_INSTANCE_VIEW });
	});

	it('includes the release channel suffix in the document title on non-stable channels', async () => {
		const pinia = createPinia();
		const settingsStore = useSettingsStore(pinia);
		settingsStore.settings.releaseChannel = 'beta';
		renderView({ pinia });
		await waitAllPromises();

		expect(document.title).toBe('Workflow limits - n8n[BETA]');
	});

	it('returns to the Policies page when the back button is clicked', async () => {
		const { getByRole } = renderView({ pinia: createPinia() });

		await fireEvent.click(getByRole('button', { name: 'Policies' }));

		expect(push).toHaveBeenCalledExactlyOnceWith({ name: VIEWS.SECURITY_SETTINGS });
	});
});
