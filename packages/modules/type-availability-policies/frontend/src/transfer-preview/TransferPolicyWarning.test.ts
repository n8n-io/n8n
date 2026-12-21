import type { PolicyViolation } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import TransferPolicyWarning from './TransferPolicyWarning.vue';
import type { TransferPreview } from './useTransferPreview';

const restrictedTypesDialogStub = {
	props: ['open', 'violations', 'projectId', 'projectName'],
	template:
		'<div v-if="open" data-test-id="restricted-types-dialog" :data-project="projectName" :data-project-id="projectId">{{ violations.length }} violations<slot name="icon" :violation="violations[0]" /></div>',
};

function violation(subjectType: string, subject: string): PolicyViolation {
	return {
		kind: `${subjectType}-unavailable`,
		checkId: `${subjectType}-availability`,
		message: `"${subject}" is blocked`,
		subject,
		subjectType,
		scope: 'project',
	};
}

const slack = violation('nodeType', 'n8n-nodes-base.slack');
const github = violation('credentialType', 'githubApi');

const EMPTY: TransferPreview = {
	restricted: [],
	unpublishReasons: [],
	workflowsToUnpublish: [],
	checkFailed: false,
};

function previewOf(overrides: Partial<TransferPreview>): TransferPreview {
	return { ...EMPTY, ...overrides };
}

const renderComponent = createComponentRenderer(TransferPolicyWarning, {
	props: {
		preview: EMPTY,
		resourceType: 'workflow',
		projectId: 'project-dest',
		projectName: 'Marketing',
		labelOf: () => undefined,
	},
	global: { stubs: { RestrictedTypesDialog: restrictedTypesDialogStub } },
});

const WARNING = 'transfer-policy-warning';
const VIEW_RESTRICTED = 'transfer-policy-warning-view-restricted';

describe('TransferPolicyWarning', () => {
	it('renders nothing when the move restricts and unpublishes nothing', () => {
		const { queryByTestId } = renderComponent();

		expect(queryByTestId(WARNING)).not.toBeInTheDocument();
	});

	const bullets = (warning: HTMLElement) =>
		Array.from(warning.querySelectorAll('li'), (li) => li.textContent?.replace(/\s+/g, ' ').trim());

	describe.each([
		[
			'workflow',
			"Marketing doesn't allow 1 node and 1 credential it uses, so it can't run or be published there. View restricted items",
		],
		[
			'folder',
			"Marketing doesn't allow 1 node and 1 credential its workflows use, so they can't run or be published there. View restricted items",
		],
	] as const)('when a %s has restricted types', (resourceType, bullet) => {
		it('lists the restricted types with a link that opens the dialog', async () => {
			const { getByTestId, queryByTestId } = renderComponent({
				props: { resourceType, preview: previewOf({ restricted: [slack, github] }) },
			});

			expect(bullets(getByTestId(WARNING))).toEqual([bullet]);
			expect(queryByTestId('restricted-types-dialog')).not.toBeInTheDocument();

			await userEvent.click(getByTestId(VIEW_RESTRICTED));

			const dialog = getByTestId('restricted-types-dialog');
			expect(dialog).toHaveTextContent('2 violations');
			expect(dialog).toHaveAttribute('data-project', 'Marketing');
			expect(dialog).toHaveAttribute('data-project-id', 'project-dest');
		});
	});

	it.each([
		['one node', [slack], '1 node it uses'],
		['several nodes', [slack, violation('nodeType', 'n8n-nodes-base.gmail')], '2 nodes it uses'],
		['credentials only', [github], '1 credential it uses'],
		['a type repeated across workflows once', [slack, slack], '1 node it uses'],
		['unknown subject types as items', [violation('somethingElse', 'thing')], '1 item it uses'],
	])('counts %s', (_name, restricted, text) => {
		const { getByTestId } = renderComponent({ props: { preview: previewOf({ restricted }) } });

		expect(getByTestId(WARNING)).toHaveTextContent(text);
	});

	describe('when a credential has restricted types', () => {
		const renderCredential = (
			restricted: PolicyViolation[],
			labelOf: (violation: PolicyViolation) => string | undefined = () => undefined,
		) =>
			renderComponent({
				props: {
					resourceType: 'credential',
					preview: previewOf({ restricted }),
					labelOf,
				},
			});

		it('names the credential type by the host label and offers no list', () => {
			const { getByTestId, queryByTestId } = renderCredential([github], () => 'GitHub API');

			expect(getByTestId(WARNING)).toHaveTextContent(
				"Marketing doesn't allow GitHub API credentials, so this credential can't be used there.",
			);
			expect(queryByTestId(VIEW_RESTRICTED)).not.toBeInTheDocument();
		});

		it.each([
			['the subject when the host has no label', github, 'allow githubApi credentials'],
			['the message without a subject', { ...github, subject: undefined }, 'allow "githubApi" is'],
		])('falls back to %s', (_name, restricted, text) => {
			const { getByTestId } = renderCredential([restricted]);

			expect(getByTestId(WARNING)).toHaveTextContent(text);
		});
	});

	it('lists the removed sharing, the unpublish, and the review for a workflow', () => {
		const { getByTestId } = renderComponent({
			props: {
				preview: previewOf({ reviewRequired: true }),
				leadingBullets: ['Existing sharing is removed'],
			},
		});

		expect(getByTestId(WARNING)).toHaveTextContent('After moving');
		expect(bullets(getByTestId(WARNING))).toEqual([
			'Existing sharing is removed',
			'The workflow is unpublished',
			'To publish it again, it needs to be reviewed first',
		]);
	});

	it('lists the unpublish and the policy reason when a policy blocks the published version', () => {
		const { getByTestId } = renderComponent({
			props: { preview: previewOf({ unpublishReasons: [slack] }) },
		});

		expect(bullets(getByTestId(WARNING))).toEqual([
			'The workflow is unpublished',
			"Marketing doesn't allow 1 node its published version uses.",
		]);
	});

	it('counts every unpublished workflow of a folder once and the reviews apart', () => {
		const { getByTestId } = renderComponent({
			props: {
				resourceType: 'folder',
				preview: previewOf({
					workflowsToUnpublish: [
						{ id: 'wf-1', name: 'Daily', reviewRequired: true },
						{ id: 'wf-2', name: 'Weekly' },
						{ id: 'wf-3', name: 'Monthly', reviewRequired: true },
					],
				}),
			},
		});

		expect(bullets(getByTestId(WARNING))).toEqual([
			'3 workflows are unpublished',
			"Marketing doesn't allow some nodes or credentials their published versions use.",
			'To publish them again, they need to be reviewed first',
		]);
	});

	it('names one unpublished folder workflow in the singular', () => {
		const { getByTestId } = renderComponent({
			props: {
				resourceType: 'folder',
				preview: previewOf({
					workflowsToUnpublish: [{ id: 'wf-1', name: 'Daily', reviewRequired: true }],
				}),
			},
		});

		expect(bullets(getByTestId(WARNING))).toEqual([
			'1 workflow is unpublished',
			'To publish it again, it needs to be reviewed first',
		]);
	});

	it.each([
		['workflow', previewOf({ workflowsToUnpublish: [{ id: 'wf-1', name: 'Daily' }] })],
		['folder', previewOf({ unpublishReasons: [slack] })],
		[
			'credential',
			previewOf({ unpublishReasons: [slack], workflowsToUnpublish: [{ id: 'a', name: 'A' }] }),
		],
	] as const)('ignores the unpublish fields that do not apply to a %s', (resourceType, preview) => {
		const { queryByTestId } = renderComponent({ props: { resourceType, preview } });

		expect(queryByTestId(WARNING)).not.toBeInTheDocument();
	});

	describe('when a policy check failed', () => {
		it.each(['workflow', 'folder', 'credential'] as const)(
			'says so alone for a %s',
			(resourceType) => {
				const { getByTestId, queryByTestId } = renderComponent({
					props: { resourceType, preview: previewOf({ checkFailed: true }) },
				});

				expect(getByTestId(WARNING)).toHaveTextContent(
					"n8n couldn't check every policy of Marketing, so some items may be restricted after the move.",
				);
				expect(queryByTestId(VIEW_RESTRICTED)).not.toBeInTheDocument();
			},
		);

		it('ends the list with a short note when another bullet names a policy', () => {
			const { getByTestId } = renderComponent({
				props: {
					preview: previewOf({ restricted: [slack], unpublishReasons: [slack], checkFailed: true }),
				},
			});

			expect(bullets(getByTestId(WARNING))).toEqual([
				'The workflow is unpublished',
				"Marketing doesn't allow 1 node it uses, so it can't run or be published there. View restricted items",
				'Some policy checks failed, so other items may also be restricted.',
			]);
		});
	});

	it('passes the icon slot through to the dialog', async () => {
		const { getByTestId, getByText } = renderComponent({
			props: { preview: previewOf({ restricted: [slack] }) },
			slots: { icon: '<b>row icon for {{ violation.subject }}</b>' },
		});

		await userEvent.click(getByTestId(VIEW_RESTRICTED));

		expect(getByText('row icon for n8n-nodes-base.slack')).toBeInTheDocument();
	});
});
