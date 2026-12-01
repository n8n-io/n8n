import type { AppResponse, AppTemplateSummary } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/vue';

import { installAppTemplate, listAppTemplates } from '../../apps.api';
import { APP_DETAIL_VIEW } from '../../apps.constants';
import AppTemplatesDialog from './AppTemplatesDialog.vue';

vi.mock('../../apps.api');

const showError = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));
const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRouter: () => ({ push }),
}));

const approvalPortal: AppTemplateSummary = {
	id: 'approval-portal',
	name: 'Approval portal',
	description: 'Collect requests and let a reviewer approve or reject each one.',
	category: 'approvals',
	includes: { dataTables: 1, workflows: 2 },
};

const installed: AppResponse = {
	id: 'app-1',
	projectId: 'project-1',
	name: 'Approval portal',
	namespace: 'approvals-abc123',
	draftVersionId: 'version-1',
	publishedVersionId: null,
	publishedUrl: null,
	createdAt: '2026-12-01T10:00:00.000Z',
	updatedAt: '2026-12-01T10:00:00.000Z',
};

const renderComponent = createComponentRenderer(AppTemplatesDialog, {
	props: { open: true, projectId: 'project-1' },
});

describe('AppTemplatesDialog', () => {
	beforeEach(() => {
		vi.mocked(listAppTemplates).mockResolvedValue({ data: [approvalPortal], count: 1 });
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('lists the templates of the project', async () => {
		renderComponent();

		const card = await screen.findByTestId('app-template-approval-portal');
		expect(card).toHaveTextContent('Approval portal');
		expect(card).toHaveTextContent(
			'Collect requests and let a reviewer approve or reject each one.',
		);
		expect(card).toHaveTextContent('Approvals');
		expect(card).toHaveTextContent('Includes 1 data table and 2 workflows');
		expect(listAppTemplates).toHaveBeenCalledWith(expect.anything(), 'project-1');
	});

	it('does not load the templates while the dialog is closed', () => {
		renderComponent({ props: { open: false } });

		expect(listAppTemplates).not.toHaveBeenCalled();
	});

	it('shows a message when there are no templates', async () => {
		vi.mocked(listAppTemplates).mockResolvedValue({ data: [], count: 0 });
		renderComponent();

		expect(await screen.findByTestId('app-templates-empty')).toBeInTheDocument();
	});

	it('shows an error when the templates do not load', async () => {
		vi.mocked(listAppTemplates).mockRejectedValue(new Error('Server error'));
		renderComponent();

		expect(await screen.findByTestId('app-templates-error')).toBeInTheDocument();
		expect(showError).toHaveBeenCalledWith(expect.any(Error), 'Could not load templates');
	});

	it('creates the app, closes the dialog and opens the app', async () => {
		vi.mocked(installAppTemplate).mockResolvedValue(installed);
		const { emitted } = renderComponent();

		await userEvent.click(await screen.findByTestId('app-template-use-approval-portal'));

		await waitFor(() => expect(emitted('update:open')).toEqual([[false]]));
		expect(installAppTemplate).toHaveBeenCalledWith(
			expect.anything(),
			'project-1',
			'approval-portal',
		);
		expect(push).toHaveBeenCalledWith({
			name: APP_DETAIL_VIEW,
			params: { projectId: 'project-1', appId: 'app-1' },
		});
	});

	it('keeps the dialog open and shows the error when the install fails', async () => {
		vi.mocked(installAppTemplate).mockRejectedValue(new Error('No permission'));
		const { emitted } = renderComponent();

		await userEvent.click(await screen.findByTestId('app-template-use-approval-portal'));

		await waitFor(() =>
			expect(showError).toHaveBeenCalledWith(
				expect.any(Error),
				'Could not create the app from the template',
			),
		);
		expect(emitted('update:open')).toBeUndefined();
		expect(push).not.toHaveBeenCalled();
		expect(screen.getByTestId('app-template-use-approval-portal')).toBeEnabled();
	});

	it('does not start a second install while one runs', async () => {
		let finish: (app: AppResponse) => void = () => {};
		vi.mocked(installAppTemplate).mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		renderComponent();
		const button = await screen.findByTestId('app-template-use-approval-portal');

		await userEvent.click(button);
		await userEvent.click(button);

		expect(installAppTemplate).toHaveBeenCalledTimes(1);
		expect(button).toBeDisabled();
		finish(installed);
		await waitFor(() => expect(push).toHaveBeenCalled());
	});

	it('ignores a close request while an install runs', async () => {
		let finish: (app: AppResponse) => void = () => {};
		vi.mocked(installAppTemplate).mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const { emitted } = renderComponent();
		await userEvent.click(await screen.findByTestId('app-template-use-approval-portal'));

		await userEvent.keyboard('{Escape}');
		expect(emitted('update:open')).toBeUndefined();

		finish(installed);
		await waitFor(() => expect(emitted('update:open')).toEqual([[false]]));
	});
});
