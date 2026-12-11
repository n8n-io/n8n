import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';

import {
	otherProjectCredential,
	outsideAccessWorkflow,
	usedBy,
} from '../__tests__/missingDependencies.fixtures';
import PromoteSelectionDialog from './PromoteSelectionDialog.vue';

const renderComponent = createComponentRenderer(PromoteSelectionDialog, {
	props: {
		open: true,
		changeCount: 3,
		environmentName: 'Production',
		createBranchOnPromotion: false,
		providerType: 'git',
	},
});

describe('PromoteSelectionDialog', () => {
	beforeEach(() => {
		createTestingPinia();
	});

	// LIGO-1667: selection dialog title and body must use the approved copy without naming the branch.
	it('names the change count and the destination environment', async () => {
		const { findByTestId, getByRole, getByTestId, queryByTestId } = renderComponent();

		const dialog = await findByTestId('promote-selection-dialog');
		expect(getByRole('heading', { name: 'Promote 3 changes to Production?' })).toBeVisible();
		// The dialog also holds the hidden description, so read the text of the visible body.
		const body = dialog.querySelector('[data-slot="dialog-body"]');
		expect(body).toHaveTextContent('This promotes the selected changes to Production.');
		expect(dialog).toHaveAccessibleDescription('This promotes the selected changes to Production.');
		expect(queryByTestId('promotion-unresolved-summary')).not.toBeInTheDocument();
		expect(getByTestId('promote-confirm-button')).toHaveTextContent(/^Promote$/);
	});

	// LIGO-1667: selection dialog title names the destination environment for singular and plural counts.
	it.each([
		{
			changeCount: 1,
			environmentName: 'Production',
			expectedTitle: 'Promote 1 change to Production?',
		},
		{
			changeCount: 11,
			environmentName: 'Production',
			expectedTitle: 'Promote 11 changes to Production?',
		},
	])(
		'names the destination environment in the dialog title for $changeCount change(s)',
		async ({ changeCount, environmentName, expectedTitle }) => {
			const { findByTestId } = renderComponent({
				props: { changeCount, environmentName },
			});

			const dialog = await findByTestId('promote-selection-dialog');
			expect(within(dialog).getByRole('heading').textContent?.trim()).toBe(expectedTitle);
		},
	);

	it('warns above the message field about the workflows that the Promote leaves without a dependency', async () => {
		const { findByTestId, getAllByTestId, getByRole, getByTestId } = renderComponent({
			props: {
				unresolved: [
					otherProjectCredential,
					{
						...outsideAccessWorkflow,
						consumers: usedBy(
							{ id: 'w1', name: 'Invoice reconciliation' },
							{ id: 'w2', name: 'Payment reminders' },
							{ id: 'w3', name: 'Weekly KPI report' },
						),
					},
				],
			},
		});

		const dialog = await findByTestId('promote-selection-dialog');
		// The title is the same with and without missing dependencies.
		expect(getByRole('heading', { name: 'Promote 3 changes to Production?' })).toBeVisible();
		const lead = "3 workflows can't be published because their dependencies can't be promoted.";
		expect(getByTestId('promotion-unresolved-lead')).toHaveTextContent(lead);
		expect(dialog).toHaveAccessibleDescription(
			`This promotes the selected changes to Production. ${lead}`,
		);
		expect(
			getAllByTestId('promotion-unresolved-row').map((row) =>
				[...row.children].map((child) => child.textContent?.trim()),
			),
		).toEqual([
			['Invoice reconciliation', 'Missing CRM key, Send audit log.'],
			['Payment reminders', 'Missing Send audit log.'],
			['Weekly KPI report', 'Missing Send audit log.'],
		]);
		// The warning replaces the body sentence, and comes before the message field.
		const body = dialog.querySelector('[data-slot="dialog-body"]');
		expect(body).not.toHaveTextContent('This promotes the selected changes');
		expect(
			getByTestId('promotion-unresolved-summary').compareDocumentPosition(
				getByTestId('promote-commit-message'),
			) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		// The confirm button repeats the label of the button of the page.
		expect(getByTestId('promote-confirm-button')).toHaveTextContent(/^Promote 3 changes$/);
		expect(dialog).not.toHaveTextContent(/unresolved/i);
		// The message field keeps the focus, below the list.
		await waitFor(() => expect(getByTestId('promote-commit-message')).toHaveFocus());
	});

	it('uses the singular for one workflow, and counts the dependencies that its row does not name', async () => {
		const consumers = usedBy({ id: 'w1', name: 'Invoice reconciliation' });
		const { findByTestId, getByTestId } = renderComponent({
			props: {
				changeCount: 1,
				unresolved: [
					otherProjectCredential,
					{ ...outsideAccessWorkflow, consumers },
					{ ...otherProjectCredential, id: 'c9', name: 'ERP key' },
					{ ...otherProjectCredential, id: 'c10', name: 'Tax API' },
				],
			},
		});

		expect(await findByTestId('promotion-unresolved-lead')).toHaveTextContent(
			"1 workflow can't be published because its dependency can't be promoted.",
		);
		expect(getByTestId('promotion-unresolved-row')).toHaveTextContent(
			'Missing CRM key, Send audit log and 2 more.',
		);
		expect(getByTestId('promote-confirm-button')).toHaveTextContent(/^Promote 1 change$/);
	});

	it('counts and names the dependencies when no workflow uses them', async () => {
		const { findByTestId, getAllByTestId } = renderComponent({
			props: {
				unresolved: [
					{ ...otherProjectCredential, consumers: [] },
					{ ...outsideAccessWorkflow, consumers: [] },
				],
			},
		});

		expect(await findByTestId('promotion-unresolved-lead')).toHaveTextContent(
			/^2 dependencies are not promoted\.$/,
		);
		expect(
			getAllByTestId('promotion-unresolved-row').map((row) => row.textContent?.trim()),
		).toEqual(['CRM key', 'Send audit log']);
	});

	it('confirms with the message when the Promote leaves out dependencies', async () => {
		const { findByTestId, getByTestId, emitted } = renderComponent({
			props: { unresolved: [otherProjectCredential] },
		});

		await userEvent.type(await findByTestId('promote-commit-message'), 'Route leads by region');
		await userEvent.click(getByTestId('promote-confirm-button'));

		expect(emitted('confirm')).toEqual([['Route leads by region']]);
	});

	// LIGO-1667: selection dialog body uses the approved copy without naming the branch.
	it.each([
		{
			setup: 'Generic Git pushing directly to the base branch',
			providerType: 'git' as const,
			createBranchOnPromotion: false,
			expected: 'This promotes the selected changes to Staging.',
		},
		{
			setup: 'GitLab pushing directly to the base branch',
			providerType: 'gitlab' as const,
			createBranchOnPromotion: false,
			expected: 'This promotes the selected changes to Staging.',
		},
		{
			setup: 'Generic Git creating a new branch',
			providerType: 'git' as const,
			createBranchOnPromotion: true,
			expected: 'This pushes the changes to a new branch. Merge it to get them to Staging.',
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
			const { findByTestId } = renderComponent({
				props: {
					environmentName: 'Staging',
					createBranchOnPromotion,
					providerType,
				},
			});

			const dialog = await findByTestId('promote-selection-dialog');
			const body = dialog.querySelector('[data-slot="dialog-body"]');
			expect(body).toHaveTextContent(expected);
			expect(dialog).toHaveAccessibleDescription(expected);
		},
	);

	it('confirms without a message when the field is empty or blank', async () => {
		const { findByTestId, getByTestId, emitted } = renderComponent();

		await userEvent.type(await findByTestId('promote-commit-message'), '   ');
		await userEvent.click(getByTestId('promote-confirm-button'));

		expect(emitted('confirm')).toEqual([[undefined]]);
	});

	it('confirms with the trimmed message', async () => {
		const { findByTestId, getByTestId, emitted } = renderComponent();

		await userEvent.type(await findByTestId('promote-commit-message'), '  Route leads by region  ');
		await userEvent.click(getByTestId('promote-confirm-button'));

		expect(emitted('confirm')).toEqual([['Route leads by region']]);
	});

	it('limits the message to the length that the API accepts and counts it', async () => {
		const { findByTestId, getByTestId } = renderComponent();

		const field = await findByTestId('promote-commit-message');
		expect(field).toHaveAttribute('maxlength', '1000');
		expect(getByTestId('promote-commit-message-character-count')).toHaveTextContent('0/1000');

		await userEvent.type(field, 'Route leads');

		expect(getByTestId('promote-commit-message-character-count')).toHaveTextContent('11/1000');

		await userEvent.clear(field);

		expect(getByTestId('promote-commit-message-character-count')).toHaveTextContent('0/1000');
	});

	it('closes without confirming on cancel', async () => {
		const { findByTestId, emitted } = renderComponent();

		await userEvent.click(await findByTestId('promote-cancel-button'));

		expect(emitted('update:open')).toEqual([[false]]);
		expect(emitted('confirm')).toBeUndefined();
	});
});
