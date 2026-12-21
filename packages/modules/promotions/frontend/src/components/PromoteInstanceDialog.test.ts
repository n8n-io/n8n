import type { PromotionPromoteCheck } from '@n8n/api-types';
import type { NotificationOptions } from '@n8n/composables/useToast';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { render as renderToast, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { defineComponent } from 'vue';

import { promoted } from '../__tests__/bindings.fixtures';
import {
	deletedWorkflowWarning,
	otherProjectCredential,
	outsideAccessWorkflow,
	personalCredential,
	personalWorkflow,
	usedBy,
} from '../__tests__/missingDependencies.fixtures';
import type * as PromotionsApi from '../promotionsSettings.api';
import PromoteInstanceDialog from './PromoteInstanceDialog.vue';

const api = vi.hoisted(() => ({
	promotePackage: vi.fn<typeof PromotionsApi.promotePackage>(),
	fetchPromoteCheck: vi.fn<typeof PromotionsApi.fetchPromoteCheck>(),
}));

const getPromotionSettings = vi.hoisted(() => vi.fn());

vi.mock('../promotionsSettings.api', () => api);
vi.mock('../promotions.api', () => ({
	getPromotionSettings,
}));

const mockShowError = vi.fn();
const mockShowMessage = vi.fn<(options: Partial<NotificationOptions>) => void>();

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mockShowError, showMessage: mockShowMessage }),
}));

const promoteResult = (branchName = 'main') =>
	promoted({ git: { commitSha: 'abc123', branchName } });

const REVISION = 'a'.repeat(64);

const promoteCheck = (fields: Partial<PromotionPromoteCheck> = {}): PromotionPromoteCheck => ({
	missingDependencies: [],
	warnings: [],
	revision: REVISION,
	...fields,
});

const renderComponent = createComponentRenderer(PromoteInstanceDialog, {
	props: {
		open: true,
		environmentId: 'environment-1',
		environmentName: 'Production',
		baseBranchName: 'main',
		createBranchOnPromotion: false,
		providerType: 'git',
	},
});

describe('PromoteInstanceDialog', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		createTestingPinia();
		api.fetchPromoteCheck.mockResolvedValue(promoteCheck());
		getPromotionSettings.mockResolvedValue({
			reviewsEnabled: true,
			requireApproval: 'whenConfigured',
		});
	});

	it.each([
		{
			case: 'reviews are off',
			settings: { reviewsEnabled: false, requireApproval: 'alwaysRequired' },
			providerType: 'gitlab' as const,
			createBranchOnPromotion: true,
			body: 'This promotes all projects on this instance to Production.',
		},
		{
			case: 'Always required applies to GitLab',
			settings: { reviewsEnabled: true, requireApproval: 'alwaysRequired' },
			providerType: 'gitlab' as const,
			createBranchOnPromotion: false,
			body: 'This opens a merge request in GitLab. The changes reach Production when it is merged.',
		},
		{
			case: 'Always required leaves Generic Git to its own setting',
			settings: { reviewsEnabled: true, requireApproval: 'alwaysRequired' },
			providerType: 'git' as const,
			createBranchOnPromotion: false,
			body: 'This promotes all projects on this instance to Production.',
		},
		{
			case: 'the policy is unknown and could change the branch',
			settings: undefined,
			providerType: 'gitlab' as const,
			createBranchOnPromotion: true,
			body: 'This promotes all projects on this instance to Production.',
		},
		{
			case: 'the policy is unknown but cannot add a branch',
			settings: undefined,
			providerType: 'git' as const,
			createBranchOnPromotion: false,
			body: 'This promotes all projects on this instance to Production.',
		},
	])(
		'says where the promote goes when $case',
		async ({ settings, providerType, createBranchOnPromotion, body }) => {
			if (settings) getPromotionSettings.mockResolvedValue(settings);
			else getPromotionSettings.mockRejectedValue(new Error('Forbidden'));
			const { findByTestId } = renderComponent({
				props: { providerType, createBranchOnPromotion },
			});

			const dialog = await findByTestId('promote-instance-dialog');
			await waitAllPromises();
			expect(dialog.querySelector('[data-slot="dialog-body"]')).toHaveTextContent(body);
			expect(dialog).toHaveAccessibleDescription(body);
		},
	);

	it('promotes without a commit message when the field is empty or blank', async () => {
		api.promotePackage.mockResolvedValue(promoteResult('main'));
		const { findByTestId, getByTestId } = renderComponent();

		await userEvent.type(await findByTestId('promote-commit-message'), '   ');
		expect(getByTestId('promote-confirm-button')).toBeEnabled();
		await userEvent.click(getByTestId('promote-confirm-button'));

		await waitFor(() =>
			expect(api.promotePackage).toHaveBeenCalledWith(expect.anything(), 'environment-1', {}),
		);
	});

	// LIGO-1667: instance dialog body uses the approved copy without naming the branch.
	it.each([
		{
			setup: 'Generic Git pushing directly to the base branch',
			providerType: 'git' as const,
			createBranchOnPromotion: false,
			expected: 'This promotes all projects on this instance to Staging.',
		},
		{
			setup: 'GitLab pushing directly to the base branch',
			providerType: 'gitlab' as const,
			createBranchOnPromotion: false,
			expected: 'This promotes all projects on this instance to Staging.',
		},
		{
			setup: 'Generic Git creating a new branch',
			providerType: 'git' as const,
			createBranchOnPromotion: true,
			expected:
				'This pushes all projects on this instance to a new branch. Merge it to get them to Staging.',
		},
		{
			setup: 'GitLab opening a merge request',
			providerType: 'gitlab' as const,
			createBranchOnPromotion: true,
			expected:
				'This opens a merge request in GitLab. The changes reach Staging when it is merged.',
		},
	])(
		'names the destination environment in the dialog body for $setup',
		async ({ providerType, createBranchOnPromotion, expected }) => {
			const { findByRole, findByTestId } = renderComponent({
				props: {
					environmentName: 'Staging',
					providerType,
					createBranchOnPromotion,
				},
			});

			const dialog = await findByTestId('promote-instance-dialog');
			await waitAllPromises();
			expect(await findByRole('heading', { name: 'Promote changes to Staging' })).toBeVisible();

			// The heading already names the environment, so inspect the visible dialog body itself.
			const body = dialog.querySelector('[data-slot="dialog-body"]');
			expect(body).toHaveTextContent(expected);
			expect(dialog).toHaveAccessibleDescription(expected);
		},
	);

	it.each([
		{ projectEnvironments: true, shown: true },
		{ projectEnvironments: false, shown: false },
		{ projectEnvironments: undefined, shown: false },
	])(
		'shows the note on projects with their own environment: $shown when the setting is $projectEnvironments',
		async ({ projectEnvironments, shown }) => {
			if (projectEnvironments === undefined) {
				getPromotionSettings.mockRejectedValue(new Error('Forbidden'));
			} else {
				getPromotionSettings.mockResolvedValue({
					reviewsEnabled: true,
					requireApproval: 'whenConfigured',
					projectEnvironments,
				});
			}
			const { findByTestId } = renderComponent();

			const dialog = await findByTestId('promote-instance-dialog');
			await waitAllPromises();
			const body = dialog.querySelector('[data-slot="dialog-body"]');
			const note = 'Projects that promote to their own environment are left out.';
			if (shown) expect(body).toHaveTextContent(note);
			else expect(body).not.toHaveTextContent(note);
		},
	);

	// LIGO-1673: instance Promote shows the result in a toast and closes the dialog.
	it('promotes with the trimmed message, shows a success toast and closes the dialog', async () => {
		api.promotePackage.mockResolvedValue(promoteResult('main'));
		const { findByTestId, findByRole, getByTestId, queryByTestId, emitted } = renderComponent({
			props: { environmentName: 'Staging' },
		});
		expect(await findByRole('heading', { name: 'Promote changes to Staging' })).toBeVisible();

		await userEvent.type(await findByTestId('promote-commit-message'), '  Deploy today  ');
		await userEvent.click(getByTestId('promote-confirm-button'));

		await waitFor(() =>
			expect(api.promotePackage).toHaveBeenCalledWith(expect.anything(), 'environment-1', {
				commitMessage: 'Deploy today',
			}),
		);
		await waitFor(() =>
			expect(mockShowMessage).toHaveBeenCalledWith({
				title: 'Instance promoted',
				message: 'Promoted to Staging.',
				type: 'success',
			}),
		);
		expect(emitted('update:open')).toEqual([[false]]);
		expect(queryByTestId('promote-result-summary')).not.toBeInTheDocument();
		expect(queryByTestId('promote-close-button')).not.toBeInTheDocument();
	});

	it('names the review branch when promoting the instance without a merge request', async () => {
		const reviewBranch = 'n8n-promotion/2026-01-01T00-00-00-000Z';
		api.promotePackage.mockResolvedValue(promoteResult(reviewBranch));
		const { findByTestId, getByTestId, emitted } = renderComponent({
			props: {
				environmentName: 'Staging',
				providerType: 'git',
				createBranchOnPromotion: true,
			},
		});

		await userEvent.type(await findByTestId('promote-commit-message'), 'Deploy today');
		await userEvent.click(getByTestId('promote-confirm-button'));

		await waitFor(() =>
			expect(mockShowMessage).toHaveBeenCalledWith({
				title: 'Instance promoted',
				message: `Pushed to ${reviewBranch}.`,
				type: 'success',
			}),
		);
		expect(emitted('update:open')).toEqual([[false]]);
	});

	// LIGO-1673: a merge request without warnings closes the dialog and uses the standard toast duration.
	it('links the merge request in a success toast with the standard duration and closes the dialog', async () => {
		api.promotePackage.mockResolvedValue({
			...promoteResult('n8n-promotion/2026-01-01T00-00-00-000Z'),
			// eslint-disable-next-line id-denylist -- the merge request number of the API
			review: { reviewId: 'review-1', number: 3, webUrl: 'https://gitlab.example/mr/3' },
		});
		const { findByTestId, getByTestId, queryByTestId, emitted } = renderComponent({
			props: { environmentName: 'Staging', providerType: 'gitlab', createBranchOnPromotion: true },
		});

		await userEvent.type(await findByTestId('promote-commit-message'), 'Deploy today');
		await userEvent.click(getByTestId('promote-confirm-button'));

		await waitFor(() =>
			expect(mockShowMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Instance promoted',
					type: 'success',
				}),
			),
		);
		const toastOptions = mockShowMessage.mock.calls[0]?.[0];
		expect(toastOptions?.duration).toBeUndefined();
		expect(emitted('update:open')).toEqual([[false]]);
		expect(queryByTestId('promote-merge-request-link')).not.toBeInTheDocument();
		expect(queryByTestId('promote-result-summary')).not.toBeInTheDocument();
		expect(queryByTestId('promote-close-button')).not.toBeInTheDocument();

		const toast = renderToast(defineComponent({ render: () => toastOptions?.message }));
		expect(toast.container).toHaveTextContent('A merge request was opened.');
		const link = toast.getByRole('link', { name: 'merge request' });
		expect(link).toHaveAttribute('href', 'https://gitlab.example/mr/3');
		expect(link).toHaveAttribute('target', '_blank');
		expect(link).toHaveStyle({ textDecoration: 'underline' });
		expect(toast.queryByText(/Promoted to|Pushed to/)).not.toBeInTheDocument();
	});

	// LIGO-1673: warnings close the dialog and keep a warning toast open with safe links.
	it('links the merge request n8n wrote and leaves URLs in GitLab warnings as text in a sticky warning toast', async () => {
		api.promotePackage.mockResolvedValue({
			...promoteResult('n8n-promotion/2026-01-01T00-00-00-000Z'),
			// eslint-disable-next-line id-denylist -- the merge request number of the API
			review: { reviewId: 'review-1', number: 3, webUrl: 'https://gitlab.example/mr/3' },
			warnings: [
				{
					message:
						'The branch feature was pushed, but no merge request was opened: see https://gitlab.example/help',
					linkUrl: 'javascript:alert(1)',
				},
				{
					message: 'ignored by the ui',
					linkUrl: 'https://gitlab.example/mr/9',
				},
			],
		});
		const { findByTestId, getByTestId, queryByTestId, emitted } = renderComponent();

		await userEvent.type(await findByTestId('promote-commit-message'), 'Deploy today');
		await userEvent.click(getByTestId('promote-confirm-button'));

		await waitFor(() =>
			expect(mockShowMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Instance promoted',
					type: 'warning',
					duration: 0,
				}),
			),
		);
		expect(emitted('update:open')).toEqual([[false]]);
		expect(queryByTestId('promote-merge-request-link')).not.toBeInTheDocument();
		expect(queryByTestId('promote-result-summary')).not.toBeInTheDocument();
		expect(queryByTestId('promote-warning')).not.toBeInTheDocument();
		expect(queryByTestId('promote-close-button')).not.toBeInTheDocument();

		const message = mockShowMessage.mock.calls[0]?.[0].message;
		const toast = renderToast(defineComponent({ render: () => message }));
		expect(toast.container).toHaveTextContent('A merge request was opened.');
		expect(toast.queryByText(/Promoted to|Pushed to/)).not.toBeInTheDocument();

		const links = toast.getAllByRole('link', { name: 'merge request' });
		expect(links).toHaveLength(2);
		expect(links[0]).toHaveAttribute('href', 'https://gitlab.example/mr/3');
		expect(links[0]).toHaveAttribute('target', '_blank');
		expect(links[1]).toHaveAttribute('href', 'https://gitlab.example/mr/9');
		expect(links[1]).toHaveAttribute('target', '_blank');

		const unsafeWarning = toast.getByText(/see https:\/\/gitlab\.example\/help/);
		expect(unsafeWarning.querySelector('a')).toBeNull();
		expect(toast.container).toHaveTextContent(
			'The merge request was opened, but n8n could not record the review. Review it on GitLab.',
		);
		expect(toast.container).not.toHaveTextContent('ignored by the ui');
	});

	it('shows an error and stays open when the push fails', async () => {
		const failure = new Error('git is unreachable');
		api.promotePackage.mockRejectedValueOnce(failure);
		const { findByTestId, getByTestId, emitted } = renderComponent();

		await userEvent.type(await findByTestId('promote-commit-message'), 'Deploy today');
		await userEvent.click(getByTestId('promote-confirm-button'));

		await waitFor(() => expect(mockShowError).toHaveBeenCalledWith(failure, expect.any(String)));
		expect(mockShowMessage).not.toHaveBeenCalled();
		expect(emitted('update:open')).toBeUndefined();
	});

	it('shows the commit message character count before typing and keeps it when cleared', async () => {
		const { findByTestId, getByTestId } = renderComponent();

		const field = await findByTestId('promote-commit-message');
		expect(field).toHaveAttribute('maxlength', '1000');
		expect(getByTestId('promote-commit-message-character-count')).toHaveTextContent('0/1000');

		await userEvent.type(field, 'Deploy today');
		expect(getByTestId('promote-commit-message-character-count')).toHaveTextContent('12/1000');

		await userEvent.clear(field);
		expect(getByTestId('promote-commit-message-character-count')).toHaveTextContent('0/1000');
	});

	describe('missing dependencies', () => {
		const statusOf = (row: HTMLElement) =>
			within(row).queryByTestId('promotion-missing-dependency-status');
		/** The name and the summary of each row. `statuses` reads the status of each row. */
		const rows = (getAllByTestId: (id: string) => HTMLElement[]) =>
			getAllByTestId('promotion-missing-dependency').map((row) =>
				[...row.children]
					.filter((part) => part !== statusOf(row))
					.map((part) => part.textContent)
					.join('')
					.trim(),
			);
		/** The workflows that cannot be published, each with the dependencies that it misses. */
		const summaryRows = (getAllByTestId: (id: string) => HTMLElement[]) =>
			getAllByTestId('promotion-unresolved-row').map((row) => row.textContent?.trim());
		const statuses = (getAllByTestId: (id: string) => HTMLElement[]) =>
			getAllByTestId('promotion-missing-dependency').map(
				(row) => statusOf(row)?.textContent?.trim() ?? null,
			);

		it('reads the check of the environment and shows nothing more when nothing is missing', async () => {
			const { findByTestId, getByRole, getByTestId, queryByTestId } = renderComponent();

			expect(await findByTestId('promote-commit-message')).toBeVisible();
			await waitFor(() =>
				expect(api.fetchPromoteCheck).toHaveBeenCalledWith(expect.anything(), 'environment-1'),
			);
			expect(queryByTestId('promote-missing-dependencies')).not.toBeInTheDocument();
			expect(getByRole('heading', { name: 'Promote changes to Production' })).toBeVisible();
			expect(getByTestId('promote-confirm-button')).toHaveTextContent(/^Promote$/);
		});

		it('names the workflows that cannot be published, lists the warnings apart, and keeps the plain title and button', async () => {
			api.fetchPromoteCheck.mockResolvedValue(
				promoteCheck({
					missingDependencies: [
						otherProjectCredential,
						{
							...outsideAccessWorkflow,
							consumers: usedBy(
								{ id: 'w1', name: 'Invoice reconciliation' },
								{ id: 'w2', name: 'Payment reminders' },
								{ id: 'w3', name: 'Weekly KPI report' },
								{ id: 'w4', name: 'Format currency' },
							),
						},
					],
					warnings: [deletedWorkflowWarning],
				}),
			);
			const { findByTestId, findByRole, getAllByTestId, getByTestId } = renderComponent();

			const summary = await findByTestId('promotion-unresolved-summary');
			const dialog = getByTestId('promote-instance-dialog');
			// The title and the button never mention the dependencies, as in the project dialog.
			expect(await findByRole('heading', { name: 'Promote changes to Production' })).toBeVisible();
			expect(getByTestId('promote-confirm-button')).toHaveTextContent(/^Promote$/);
			expect(getByTestId('promote-confirm-button')).toBeEnabled();
			const lead = "4 workflows can't be published because their dependencies can't be promoted.";
			expect(getByTestId('promotion-unresolved-lead')).toHaveTextContent(lead);
			expect(dialog).toHaveAccessibleDescription(
				`This promotes all projects on this instance to Production. ${lead}`,
			);
			expect(dialog.querySelector('[data-slot="dialog-body"]')).not.toHaveTextContent(
				'This promotes all projects on this instance',
			);
			expect(summaryRows(getAllByTestId)).toEqual([
				'Invoice reconciliationMissing CRM key, Send audit log.',
				'Payment remindersMissing Send audit log.',
				'Weekly KPI reportMissing Send audit log.',
				'Format currencyMissing Send audit log.',
			]);
			// A warning needs no confirmation. Its list is apart, and the summary is above the message.
			const section = getByTestId('promote-missing-dependencies');
			expect(section).toHaveTextContent(
				'These dependencies do not exist on this instance. Workflows that use them fail where this is applied.',
			);
			const [warnings] = getAllByTestId('promotion-missing-dependency-list');
			expect(rows((id) => within(warnings).getAllByTestId(id))).toEqual([
				'Archive invoicesWorkflow · Used by Invoice reconciliation',
			]);
			expect(
				summary.compareDocumentPosition(getByTestId('promote-commit-message')) &
					Node.DOCUMENT_POSITION_FOLLOWING,
			).toBeTruthy();
			expect(section).not.toHaveTextContent('Promote stops');
		});

		it('sends the confirmation with the revision of the check that the user saw', async () => {
			const missingDependencies = [otherProjectCredential, personalWorkflow];
			api.fetchPromoteCheck.mockResolvedValue(promoteCheck({ missingDependencies }));
			api.promotePackage.mockResolvedValue(promoted({ missingDependencies }));
			const { findByTestId, getByTestId, emitted } = renderComponent();
			await findByTestId('promote-missing-dependencies');

			await userEvent.type(getByTestId('promote-commit-message'), 'Deploy today');
			await userEvent.click(getByTestId('promote-confirm-button'));

			await waitFor(() =>
				expect(api.promotePackage).toHaveBeenCalledWith(expect.anything(), 'environment-1', {
					commitMessage: 'Deploy today',
					confirmMissingDependencies: true,
					expectedPreviewRevision: REVISION,
				}),
			);
			// The toast says what the Promote left out and the dialog closes.
			await waitFor(() =>
				expect(mockShowMessage).toHaveBeenCalledWith({
					title: 'Instance promoted',
					message: 'Promoted to Production. 2 dependencies are not included.',
					type: 'success',
				}),
			);
			expect(emitted('update:open')).toEqual([[false]]);
		});

		it('asks for no confirmation when the check has only warnings', async () => {
			api.fetchPromoteCheck.mockResolvedValue(promoteCheck({ warnings: [deletedWorkflowWarning] }));
			api.promotePackage.mockResolvedValue(promoteResult('main'));
			const { findByTestId, getByRole, getByTestId, emitted } = renderComponent();

			expect(await findByTestId('promote-missing-dependencies')).toHaveTextContent(
				'These dependencies do not exist on this instance.',
			);
			expect(getByRole('heading', { name: 'Promote changes to Production' })).toBeVisible();
			expect(getByTestId('promote-confirm-button')).toHaveTextContent(/^Promote$/);

			await userEvent.click(getByTestId('promote-confirm-button'));

			await waitFor(() =>
				expect(api.promotePackage).toHaveBeenCalledWith(expect.anything(), 'environment-1', {}),
			);
			await waitFor(() =>
				expect(mockShowMessage).toHaveBeenCalledWith({
					title: 'Instance promoted',
					message: 'Promoted to Production.',
					type: 'success',
				}),
			);
			expect(emitted('update:open')).toEqual([[false]]);
		});

		it.each([
			{
				status: 'missing-dependencies' as const,
				missingDependencies: [otherProjectCredential, outsideAccessWorkflow],
				dependencyWarnings: [],
			},
			{ status: 'preview-changed' as const },
		])('stays open and shows the new list when the Promote answers $status', async (fields) => {
			const newRevision = 'b'.repeat(64);
			api.fetchPromoteCheck
				.mockResolvedValueOnce(promoteCheck({ missingDependencies: [otherProjectCredential] }))
				.mockResolvedValue(
					promoteCheck({
						missingDependencies: [otherProjectCredential, outsideAccessWorkflow],
						revision: newRevision,
					}),
				);
			api.promotePackage
				.mockResolvedValueOnce({ environmentId: 'environment-1', ...fields })
				.mockResolvedValue(promoteResult('main'));
			const { findByTestId, getByTestId, emitted } = renderComponent();
			await findByTestId('promotion-unresolved-summary');

			await userEvent.click(getByTestId('promote-confirm-button'));

			// Nothing was pushed, so no toast shows and the dialog stays open.
			expect(await findByTestId('promote-missing-changed')).toHaveTextContent(
				'The list has changed. Review it before you continue.',
			);
			expect(mockShowMessage).not.toHaveBeenCalled();
			expect(emitted('update:open')).toBeUndefined();
			expect(mockShowError).not.toHaveBeenCalled();
			expect(api.fetchPromoteCheck).toHaveBeenCalledTimes(2);
			expect(await findByTestId('promotion-unresolved-summary')).toBeVisible();
			// Two workflows miss a dependency now: the new list is longer than the first one.
			expect(
				summaryRows((id) => within(getByTestId('promote-missing-dependencies')).getAllByTestId(id)),
			).toHaveLength(2);

			await userEvent.click(getByTestId('promote-confirm-button'));

			await waitFor(() =>
				expect(api.promotePackage).toHaveBeenLastCalledWith(expect.anything(), 'environment-1', {
					confirmMissingDependencies: true,
					expectedPreviewRevision: newRevision,
				}),
			);
			await waitFor(() =>
				expect(mockShowMessage).toHaveBeenCalledWith({
					title: 'Instance promoted',
					message: 'Promoted to Production.',
					type: 'success',
				}),
			);
			expect(emitted('update:open')).toEqual([[false]]);
		});

		it('sends no confirmation while the check loads', async () => {
			api.fetchPromoteCheck.mockReturnValue(new Promise(() => {}));
			api.promotePackage.mockResolvedValue(promoteResult('main'));
			const { findByTestId, getByTestId, emitted } = renderComponent();
			await findByTestId('promote-check-loading');

			await userEvent.click(getByTestId('promote-confirm-button'));

			await waitFor(() =>
				expect(api.promotePackage).toHaveBeenCalledWith(expect.anything(), 'environment-1', {}),
			);
			await waitFor(() =>
				expect(mockShowMessage).toHaveBeenCalledWith({
					title: 'Instance promoted',
					message: 'Promoted to Production.',
					type: 'success',
				}),
			);
			expect(emitted('update:open')).toEqual([[false]]);
		});

		describe('when the check fails and the Promote answers with a list', () => {
			const refused = {
				status: 'missing-dependencies' as const,
				environmentId: 'environment-1',
				missingDependencies: [otherProjectCredential],
				dependencyWarnings: [deletedWorkflowWarning],
			};

			/** Opens the dialog, promotes without a list, and waits for the list of the answer. */
			async function showListOfAnswer() {
				api.fetchPromoteCheck.mockRejectedValue(new Error('The check is not available'));
				api.promotePackage
					.mockResolvedValueOnce(refused)
					.mockResolvedValue(promoted({ missingDependencies: [otherProjectCredential] }));
				const rendered = renderComponent();
				await waitFor(() =>
					expect(rendered.queryByTestId('promote-check-loading')).not.toBeInTheDocument(),
				);
				await userEvent.click(rendered.getByTestId('promote-confirm-button'));
				await rendered.findByTestId('promotion-unresolved-summary');
				return rendered;
			}

			it('shows the list of the answer', async () => {
				const { findByTestId, getAllByTestId, emitted } = await showListOfAnswer();

				// The user confirmed nothing, because the dialog showed no list.
				expect(api.promotePackage).toHaveBeenLastCalledWith(expect.anything(), 'environment-1', {});
				expect(await findByTestId('promote-missing-changed')).toBeVisible();
				expect(summaryRows(getAllByTestId)).toEqual(['Invoice reconciliationMissing CRM key.']);
				// A warning has its own list, below the summary.
				expect(rows(getAllByTestId)).toEqual([
					'Archive invoicesWorkflow · Used by Invoice reconciliation',
				]);
				expect(mockShowMessage).not.toHaveBeenCalled();
				expect(emitted('update:open')).toBeUndefined();
			});

			it('reads the check again and confirms the same list with its revision', async () => {
				const { getByTestId, emitted } = await showListOfAnswer();
				api.fetchPromoteCheck.mockResolvedValue(
					promoteCheck({ missingDependencies: [otherProjectCredential] }),
				);

				await userEvent.click(getByTestId('promote-confirm-button'));

				await waitFor(() =>
					expect(api.promotePackage).toHaveBeenLastCalledWith(expect.anything(), 'environment-1', {
						confirmMissingDependencies: true,
						expectedPreviewRevision: REVISION,
					}),
				);
				await waitFor(() =>
					expect(mockShowMessage).toHaveBeenCalledWith({
						title: 'Instance promoted',
						message: 'Promoted to Production. 1 dependency is not included.',
						type: 'success',
					}),
				);
				expect(emitted('update:open')).toEqual([[false]]);
			});

			it('does not promote and shows the new list when the check has a different list', async () => {
				const { findByTestId, getAllByTestId, getByTestId, emitted } = await showListOfAnswer();
				api.fetchPromoteCheck.mockResolvedValue(
					promoteCheck({ missingDependencies: [otherProjectCredential, outsideAccessWorkflow] }),
				);

				await userEvent.click(getByTestId('promote-confirm-button'));

				expect(await findByTestId('promotion-unresolved-summary')).toBeVisible();
				expect(api.promotePackage).toHaveBeenCalledTimes(1);
				expect(getByTestId('promote-missing-changed')).toBeVisible();
				expect(summaryRows(getAllByTestId)).toHaveLength(2);
				expect(mockShowMessage).not.toHaveBeenCalled();
				expect(emitted('update:open')).toBeUndefined();
				expect(mockShowError).not.toHaveBeenCalled();

				await userEvent.click(getByTestId('promote-confirm-button'));

				await waitFor(() =>
					expect(api.promotePackage).toHaveBeenLastCalledWith(expect.anything(), 'environment-1', {
						confirmMissingDependencies: true,
						expectedPreviewRevision: REVISION,
					}),
				);
				await waitFor(() =>
					expect(mockShowMessage).toHaveBeenCalledWith({
						title: 'Instance promoted',
						message: 'Promoted to Production. 1 dependency is not included.',
						type: 'success',
					}),
				);
				expect(emitted('update:open')).toEqual([[false]]);
			});

			it('does not promote and keeps the list when the check fails again', async () => {
				const { getAllByTestId, getByTestId, emitted } = await showListOfAnswer();
				const failure = new Error('The check is not available');
				api.fetchPromoteCheck.mockRejectedValue(failure);

				await userEvent.click(getByTestId('promote-confirm-button'));

				await waitFor(() =>
					expect(mockShowError).toHaveBeenCalledWith(failure, expect.any(String)),
				);
				expect(api.promotePackage).toHaveBeenCalledTimes(1);
				expect(summaryRows(getAllByTestId)).toEqual(['Invoice reconciliationMissing CRM key.']);
				expect(mockShowMessage).not.toHaveBeenCalled();
				expect(emitted('update:open')).toBeUndefined();
				expect(getByTestId('promote-confirm-button')).toBeEnabled();
			});
		});

		it('does not show the project of a dependency or of the workflows that use it', async () => {
			api.fetchPromoteCheck.mockResolvedValue(
				promoteCheck({
					missingDependencies: [
						{ ...otherProjectCredential, project: { id: 'p2', name: 'Finance' } },
						outsideAccessWorkflow,
					],
				}),
			);
			const { findByTestId } = renderComponent();

			const summary = await findByTestId('promotion-unresolved-summary');
			expect(summary).toHaveTextContent('CRM key');
			// "Billing" is the project of the workflows. "Finance" is the project of "CRM key".
			expect(summary).not.toHaveTextContent('Billing');
			expect(summary).not.toHaveTextContent('Finance');
			expect(summary).not.toHaveTextContent(/project|owner/i);
		});

		it('shows a loading row while the check runs, then the list in the same status region', async () => {
			let resolveCheck: (check: PromotionPromoteCheck) => void = () => {};
			api.fetchPromoteCheck.mockReturnValue(
				new Promise((resolve) => {
					resolveCheck = resolve;
				}),
			);
			const { findByTestId, getByTestId, queryByTestId } = renderComponent();

			const loading = await findByTestId('promote-check-loading');
			expect(loading).toHaveTextContent('Checking the dependencies of this Promote…');
			const region = loading.closest('[role="status"]');
			expect(region).toBeInTheDocument();
			expect(queryByTestId('promote-missing-dependencies')).not.toBeInTheDocument();
			// The check does not stop the user.
			expect(getByTestId('promote-confirm-button')).toBeEnabled();
			expect(getByTestId('promote-commit-message')).toBeEnabled();

			resolveCheck(promoteCheck({ missingDependencies: [otherProjectCredential] }));

			expect(region).toContainElement(await findByTestId('promote-missing-dependencies'));
			expect(queryByTestId('promote-check-loading')).not.toBeInTheDocument();
		});

		it('names each workflow with all the dependencies that it misses, whoever owns them, and lists a warning apart', async () => {
			api.fetchPromoteCheck.mockResolvedValue(
				promoteCheck({
					missingDependencies: [otherProjectCredential, outsideAccessWorkflow, personalCredential],
					warnings: [deletedWorkflowWarning],
				}),
			);
			const { findByTestId, getAllByTestId } = renderComponent();

			await findByTestId('promotion-unresolved-summary');
			expect(summaryRows(getAllByTestId)).toEqual([
				'Invoice reconciliationMissing CRM key, Send audit log.',
				'Weekly KPI reportMissing Send audit log, Personal Gmail.',
			]);
			// A warning has no status, and the dependencies have no list of their own.
			expect(statuses(getAllByTestId)).toEqual([null]);
		});

		it.each([
			['finds nothing', async () => promoteCheck()],
			[
				'fails',
				async () => {
					throw new Error('The check is not available');
				},
			],
		])('removes the loading row when the check %s', async (_case, settle) => {
			let endCheck = () => {};
			const pending = new Promise<void>((resolve) => {
				endCheck = resolve;
			});
			api.fetchPromoteCheck.mockImplementation(async () => {
				await pending;
				return await settle();
			});
			const { findByTestId, getByTestId, queryByTestId } = renderComponent();
			expect(await findByTestId('promote-check-loading')).toBeVisible();

			endCheck();

			await waitFor(() => expect(queryByTestId('promote-check-loading')).not.toBeInTheDocument());
			expect(queryByTestId('promote-missing-dependencies')).not.toBeInTheDocument();
			expect(getByTestId('promote-confirm-button')).toBeEnabled();
		});

		it('shows the dialog without the list and promotes when the check fails', async () => {
			api.fetchPromoteCheck.mockRejectedValue(new Error('The check is not available'));
			api.promotePackage.mockResolvedValue(promoteResult('main'));
			const { findByTestId, getByTestId, queryByTestId, emitted } = renderComponent();

			await userEvent.type(await findByTestId('promote-commit-message'), 'Deploy today');
			expect(queryByTestId('promote-missing-dependencies')).not.toBeInTheDocument();
			expect(mockShowError).not.toHaveBeenCalled();

			await userEvent.click(getByTestId('promote-confirm-button'));
			await waitFor(() =>
				expect(mockShowMessage).toHaveBeenCalledWith({
					title: 'Instance promoted',
					message: 'Promoted to Production.',
					type: 'success',
				}),
			);
			expect(emitted('update:open')).toEqual([[false]]);
		});
	});
});
