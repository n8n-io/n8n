import type { AppResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';

import { approvalPortal, supportDesk } from '../../__tests__/templateFixtures';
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

async function clickCategory(id: string) {
	const item = await screen.findByTestId(`app-templates-category-${id}`);
	await userEvent.click(within(item).getByTestId('menu-item'));
}

async function openDetail(id: string) {
	await userEvent.click(await screen.findByTestId(`app-template-${id}`));
	return await screen.findByTestId(`app-template-detail-${id}`);
}

describe('AppTemplatesDialog', () => {
	beforeEach(() => {
		vi.mocked(listAppTemplates).mockResolvedValue({
			data: [approvalPortal, supportDesk],
			count: 2,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('gallery', () => {
		it('shows a card for each template and loads them for the project', async () => {
			renderComponent();

			const card = await screen.findByTestId('app-template-approval-portal');
			expect(card).toHaveTextContent('Approval portal');
			expect(card).toHaveTextContent(
				'Collect requests and let a reviewer approve or reject each one.',
			);
			expect(card).toHaveTextContent('Includes 1 data table and 2 workflows');
			expect(screen.getByTestId('app-template-support-desk')).toBeInTheDocument();
			expect(listAppTemplates).toHaveBeenCalledWith(expect.anything(), 'project-1');
		});

		it('lists the categories that have a template', async () => {
			renderComponent();

			expect(await screen.findByText('All templates')).toBeInTheDocument();
			expect(screen.getByText('Approvals')).toBeInTheDocument();
			expect(screen.getByText('Support')).toBeInTheDocument();
			expect(screen.queryByText('Intake')).not.toBeInTheDocument();
			expect(screen.queryByText('Operations')).not.toBeInTheDocument();
		});

		it('shows only the templates of the selected category', async () => {
			renderComponent();
			await screen.findByTestId('app-template-approval-portal');

			await clickCategory('support');

			expect(screen.queryByTestId('app-template-approval-portal')).not.toBeInTheDocument();
			expect(screen.getByTestId('app-template-support-desk')).toBeInTheDocument();

			await clickCategory('all');

			expect(screen.getByTestId('app-template-approval-portal')).toBeInTheDocument();
		});

		it('offers to start from scratch with all the templates', async () => {
			const { emitted } = renderComponent();

			await userEvent.click(await screen.findByTestId('app-template-blank'));

			expect(emitted('createBlank')).toHaveLength(1);
			expect(emitted('update:open')).toBeUndefined();
		});

		it('offers to start from scratch only with all the templates', async () => {
			renderComponent();
			await screen.findByTestId('app-template-blank');

			await clickCategory('support');

			expect(screen.queryByTestId('app-template-blank')).not.toBeInTheDocument();

			await clickCategory('all');

			expect(screen.getByTestId('app-template-blank')).toBeInTheDocument();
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
	});

	describe('detail', () => {
		it('shows what the template creates and starts with its name', async () => {
			renderComponent();

			const detail = await openDetail('support-desk');

			expect(detail).toHaveTextContent('Support tickets');
			expect(detail).toHaveTextContent('Ticket comments');
			expect(detail).toHaveTextContent('Support desk: Create ticket');
			expect(screen.getByTestId('app-template-name')).toHaveValue('Support desk');
			expect(screen.queryByTestId('app-templates-grid')).not.toBeInTheDocument();
		});

		it('goes back to the templates', async () => {
			renderComponent();
			await openDetail('support-desk');

			await userEvent.click(screen.getByTestId('app-template-back'));

			expect(await screen.findByTestId('app-templates-grid')).toBeInTheDocument();
		});

		it('goes back to the templates when the user picks a category', async () => {
			renderComponent();
			await openDetail('support-desk');

			await clickCategory('approvals');

			expect(await screen.findByTestId('app-template-approval-portal')).toBeInTheDocument();
			expect(screen.queryByTestId('app-template-support-desk')).not.toBeInTheDocument();
		});

		it('starts from the gallery again when the dialog opens again', async () => {
			const { rerender } = renderComponent();
			await openDetail('support-desk');
			await clickCategory('support');

			await rerender({ open: false });
			await rerender({ open: true });

			expect(await screen.findByTestId('app-template-approval-portal')).toBeInTheDocument();
			expect(screen.getByTestId('app-template-support-desk')).toBeInTheDocument();
		});
	});

	describe('install', () => {
		it('creates the app with the name of the template, closes the dialog and opens the app', async () => {
			vi.mocked(installAppTemplate).mockResolvedValue(installed);
			const { emitted } = renderComponent();
			await openDetail('approval-portal');

			await userEvent.click(screen.getByTestId('app-template-use-approval-portal'));

			await waitFor(() => expect(emitted('update:open')).toEqual([[false]]));
			expect(installAppTemplate).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				'approval-portal',
				{},
			);
			expect(push).toHaveBeenCalledWith({
				name: APP_DETAIL_VIEW,
				params: { projectId: 'project-1', appId: 'app-1' },
			});
		});

		it('creates the app with the name that the user typed', async () => {
			vi.mocked(installAppTemplate).mockResolvedValue(installed);
			renderComponent();
			await openDetail('approval-portal');
			const name = screen.getByTestId('app-template-name');

			await userEvent.clear(name);
			await userEvent.type(name, '  Expense approvals ');
			await userEvent.click(screen.getByTestId('app-template-use-approval-portal'));

			await waitFor(() => expect(installAppTemplate).toHaveBeenCalledOnce());
			expect(installAppTemplate).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				'approval-portal',
				{ name: 'Expense approvals' },
			);
		});

		it('needs a name', async () => {
			renderComponent();
			await openDetail('approval-portal');

			await userEvent.clear(screen.getByTestId('app-template-name'));

			expect(screen.getByTestId('app-template-use-approval-portal')).toBeDisabled();
		});

		it('keeps the dialog open and shows the error when the install fails', async () => {
			vi.mocked(installAppTemplate).mockRejectedValue(new Error('No permission'));
			const { emitted } = renderComponent();
			await openDetail('approval-portal');

			await userEvent.click(screen.getByTestId('app-template-use-approval-portal'));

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

		describe('while it runs', () => {
			let finish: (app: AppResponse) => void = () => {};

			beforeEach(() => {
				vi.mocked(installAppTemplate).mockReturnValue(
					new Promise((resolve) => {
						finish = resolve;
					}),
				);
			});

			async function startInstall() {
				const rendered = renderComponent();
				await openDetail('approval-portal');
				await userEvent.click(screen.getByTestId('app-template-use-approval-portal'));
				return rendered;
			}

			it('does not start a second install', async () => {
				await startInstall();

				await userEvent.click(screen.getByTestId('app-template-use-approval-portal'));

				expect(installAppTemplate).toHaveBeenCalledTimes(1);
				finish(installed);
				await waitFor(() => expect(push).toHaveBeenCalled());
			});

			it('stays on the template when the user picks a category or goes back', async () => {
				await startInstall();

				await userEvent.click(screen.getByTestId('app-template-back'));
				await clickCategory('support');

				expect(screen.getByTestId('app-template-detail-approval-portal')).toBeInTheDocument();
				finish(installed);
				await waitFor(() => expect(push).toHaveBeenCalled());
			});

			it('ignores a close request', async () => {
				const { emitted } = await startInstall();

				await userEvent.keyboard('{Escape}');
				expect(emitted('update:open')).toBeUndefined();

				finish(installed);
				await waitFor(() => expect(emitted('update:open')).toEqual([[false]]));
			});
		});
	});
});
