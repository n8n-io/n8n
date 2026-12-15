import { VIEWS } from '@n8n/frontend-constants/views';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { fireEvent } from '@testing-library/vue';
import { createPinia } from 'pinia';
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

const renderView = createComponentRenderer(ExecutionLimitsView);

describe('ExecutionLimitsView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		const previousTitle = document.title;
		onTestFinished(() => {
			document.title = previousTitle;
		});
	});

	it('shows the workflow limits introduction without a docs link or REST requests', async () => {
		document.title = 'Previous page';
		const { getByRole, getByText, queryByTestId } = renderView({ pinia: createPinia() });
		await waitAllPromises();

		expect(getByRole('heading', { name: 'Workflow limits' })).toBeInTheDocument();
		expect(
			getByText(
				'Set workflow execution limits as policies, then assign them to projects. Every workflow also follows the global instance policy.',
			),
		).toBeInTheDocument();
		expect(queryByTestId('settings-page-header-docs')).not.toBeInTheDocument();
		expect(document.title).toBe('Workflow limits - n8n');
		expect(makeRestApiRequest).not.toHaveBeenCalled();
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
