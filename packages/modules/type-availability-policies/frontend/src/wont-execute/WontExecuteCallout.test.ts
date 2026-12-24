import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { describe, it, expect } from 'vitest';

import WontExecuteCallout from './WontExecuteCallout.vue';

const ContactAdminModalStub = {
	name: 'ContactAdminModal',
	props: ['open', 'kind', 'audience', 'typeName', 'telemetrySource'],
	template:
		'<div v-if="open" data-test-id="contact-admin-modal" :data-kind="kind" :data-audience="audience" :data-type-name="String(typeName)" />',
};

const renderComponent = createComponentRenderer(WontExecuteCallout, {
	props: { causes: ['restrictedNode'] },
	global: { stubs: { ContactAdminModal: ContactAdminModalStub } },
});

describe('WontExecuteCallout', () => {
	it('leads with the count and the cause', () => {
		const { getByTestId } = renderComponent({ props: { count: 8 } });

		expect(getByTestId('wont-execute-callout')).toHaveTextContent(
			"8 workflows won't execute: restricted node",
		);
	});

	it('uses the singular for one workflow', () => {
		const { getByTestId } = renderComponent({ props: { count: 1 } });

		expect(getByTestId('wont-execute-callout')).toHaveTextContent(
			"1 workflow won't execute: restricted node",
		);
	});

	it('makes only the count and the verb bold', () => {
		const { getByTestId } = renderComponent({ props: { count: 8 } });

		expect(getByTestId('wont-execute-callout').querySelector('strong')).toHaveTextContent(
			/^8 workflows won't execute$/,
		);
	});

	it('joins several causes with "or"', () => {
		const { getByTestId } = renderComponent({
			props: { count: 4, causes: ['restrictedNode', 'restrictedCredential', 'missingCredential'] },
		});

		expect(getByTestId('wont-execute-callout')).toHaveTextContent(
			"4 workflows won't execute: restricted node, restricted credential, or missing credential",
		);
	});

	it.each([
		[
			'restrictedNode',
			'Remove the restricted node, then publish again. An admin can lift restrictions.',
		],
		[
			'restrictedCredential',
			'Use a credential of an allowed type, then publish again. An admin can lift restrictions.',
		],
		['missingCredential', 'Select another credential in the node, then publish again.'],
		[
			'credentialNeedsSetup',
			"Open the workflow and enter the details of its credential, or ask the credential's owner.",
		],
	] as const)('gives the fix of the only cause %s', (cause, expected) => {
		const { getByTestId } = renderComponent({ props: { count: 2, causes: [cause] } });

		expect(getByTestId('wont-execute-callout-fix').textContent?.replace(/\s+/g, ' ').trim()).toBe(
			expected,
		);
	});

	it('gives one shared fix for several causes', () => {
		const { getByTestId } = renderComponent({
			props: { count: 4, causes: ['restrictedNode', 'restrictedCredential', 'missingCredential'] },
		});

		expect(getByTestId('wont-execute-callout-fix')).toHaveTextContent(
			/^Fix the affected nodes or credentials\. Publish again if you change a node\. An admin can lift restrictions\.$/,
		);
	});

	it('names only the causes that the listed workflows match', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				count: 1,
				causes: ['restrictedNode', 'restrictedCredential', 'missingCredential'],
				causeCounts: { restrictedNode: 0, restrictedCredential: 0, missingCredential: 1 },
			},
		});

		const callout = getByTestId('wont-execute-callout');
		expect(callout).toHaveTextContent("1 workflow won't execute: missing credential");
		expect(callout).toHaveTextContent('Select another credential in the node');
		expect(callout).not.toHaveTextContent('restricted node');
		expect(callout).not.toHaveTextContent('admin');
		expect(queryByTestId('wont-execute-callout-admin')).not.toBeInTheDocument();
	});

	it('names every selected cause when the counts are of another selection', () => {
		const { getByTestId } = renderComponent({
			props: {
				count: 2,
				causes: ['restrictedNode', 'missingCredential'],
				causeCounts: { restrictedNode: 0 },
			},
		});

		expect(getByTestId('wont-execute-callout')).toHaveTextContent(
			"2 workflows won't execute: restricted node or missing credential",
		);
	});

	it('names every selected cause when the counts give none of them a workflow', () => {
		const { getByTestId } = renderComponent({
			props: {
				count: 2,
				causes: ['restrictedNode', 'missingCredential'],
				causeCounts: { restrictedNode: 0, missingCredential: 0 },
			},
		});

		expect(getByTestId('wont-execute-callout')).toHaveTextContent(
			"2 workflows won't execute: restricted node or missing credential",
		);
	});

	it('opens the instance admins dialog from the admin link with the keyboard, with no type named', async () => {
		const { getByRole, getByTestId, queryByTestId } = renderComponent({
			props: { count: 2, causes: ['restrictedCredential', 'missingCredential'] },
		});
		expect(queryByTestId('contact-admin-modal')).not.toBeInTheDocument();

		await userEvent.tab();
		expect(getByRole('button', { name: 'An admin' })).toHaveFocus();
		await userEvent.keyboard('{Enter}');

		const modal = getByTestId('contact-admin-modal');
		expect(modal).toHaveAttribute('data-audience', 'instance');
		expect(modal).toHaveAttribute('data-kind', 'credential');
		expect(modal).toHaveAttribute('data-type-name', 'undefined');
	});

	it('asks the node policy admins when a restricted node is listed', async () => {
		const { getByTestId } = renderComponent({
			props: { count: 2, causes: ['restrictedNode', 'restrictedCredential'] },
		});

		await fireEvent.click(getByTestId('wont-execute-callout-admin'));

		expect(getByTestId('contact-admin-modal')).toHaveAttribute('data-kind', 'node');
	});

	it('emits clear', async () => {
		const { getByTestId, emitted } = renderComponent({ props: { count: 1 } });

		await fireEvent.click(getByTestId('wont-execute-callout-clear'));

		expect(emitted('clear')).toHaveLength(1);
	});
});
