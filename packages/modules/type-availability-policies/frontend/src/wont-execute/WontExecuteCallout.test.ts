import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent } from '@testing-library/vue';
import { describe, it, expect } from 'vitest';

import WontExecuteCallout from './WontExecuteCallout.vue';

const renderComponent = createComponentRenderer(WontExecuteCallout, {
	props: { causes: ['restrictedNode'] },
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

	it('tells the user to publish the workflow again', () => {
		const { getByTestId } = renderComponent({ props: { count: 1 } });

		expect(getByTestId('wont-execute-callout')).toHaveTextContent('publish the workflow again');
	});

	it('names each selected cause, in menu order, with its fix', () => {
		const { getByTestId } = renderComponent({
			props: { count: 3, causes: ['restrictedCredential', 'missingCredential'] },
		});

		const callout = getByTestId('wont-execute-callout');
		expect(callout).toHaveTextContent(
			"3 workflows won't execute: restricted credential, missing credential",
		);
		expect(callout).toHaveTextContent('Or use a credential of an allowed type');
		expect(callout).toHaveTextContent('A node uses a credential that no longer exists');
		expect(callout).not.toHaveTextContent('remove the restricted node');
	});

	it('names only the causes that the listed workflows match', () => {
		const { getByTestId } = renderComponent({
			props: {
				count: 1,
				causes: ['restrictedNode', 'restrictedCredential', 'missingCredential'],
				causeCounts: { restrictedNode: 0, restrictedCredential: 0, missingCredential: 1 },
			},
		});

		const callout = getByTestId('wont-execute-callout');
		expect(callout).toHaveTextContent("1 workflow won't execute: missing credential");
		expect(callout).toHaveTextContent('A node uses a credential that no longer exists');
		expect(callout).not.toHaveTextContent('restricted node');
		expect(callout).not.toHaveTextContent('An admin can change the policy');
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
			"2 workflows won't execute: restricted node, missing credential",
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
			"2 workflows won't execute: restricted node, missing credential",
		);
	});

	it('says once that a workflow stays in the list until it is published again', () => {
		const { getByTestId } = renderComponent({
			props: {
				count: 3,
				causes: ['restrictedNode', 'restrictedCredential', 'missingCredential'],
				causeCounts: { restrictedNode: 1, restrictedCredential: 1, missingCredential: 1 },
			},
		});

		const text = getByTestId('wont-execute-callout').textContent ?? '';
		expect(text.split('A workflow stays in this list until you publish it again.')).toHaveLength(2);
	});

	it('emits clear', async () => {
		const { getByTestId, emitted } = renderComponent({ props: { count: 1 } });

		await fireEvent.click(getByTestId('wont-execute-callout-clear'));

		expect(emitted('clear')).toHaveLength(1);
	});
});
