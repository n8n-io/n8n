import { createTestingPinia } from '@pinia/testing';
import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import type { DigestProvider } from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';
import FirstWorkflowConnectCard from './FirstWorkflowConnectCard.vue';

type Service = DigestProvider | 'slack';

const renderComponent = createComponentRenderer(FirstWorkflowConnectCard);

const renderCard = (
	service: Service,
	props: { isConnecting?: boolean; hasFailed?: boolean; connected?: boolean } = {},
) =>
	renderComponent({
		props: { service, isConnecting: false, hasFailed: false, ...props },
		pinia: createTestingPinia(),
	});

describe('FirstWorkflowConnectCard', () => {
	it.each([
		{ provider: 'gmail' as const, button: 'Connect with Google', name: 'Gmail' },
		{ provider: 'outlook' as const, button: 'Connect with Microsoft', name: 'Outlook' },
	])('offers $button for $provider', ({ provider, button, name }) => {
		const { getByTestId, getByText } = renderCard(provider);

		expect(getByTestId('first-workflow-connect-button')).toHaveTextContent(button);
		expect(
			getByText(`Connect ${name} so the workflow can read your unread emails`),
		).toBeInTheDocument();
	});

	it('offers to connect Slack to read it and to send the digest there', () => {
		const { getByTestId, getByText } = renderCard('slack');

		expect(getByTestId('first-workflow-connect-button')).toHaveTextContent('Connect with Slack');
		expect(
			getByText(
				'Connect Slack to add your DMs and mentions to the digest. You get it in Slack too.',
			),
		).toBeInTheDocument();
	});

	it('asks to connect', async () => {
		const { getByTestId, emitted } = renderCard('gmail');

		await fireEvent.click(getByTestId('first-workflow-connect-button'));

		expect(emitted('connect')).toHaveLength(1);
	});

	it('has no way to skip the connection', () => {
		const { queryByTestId, queryByText } = renderCard('gmail');

		expect(queryByTestId('first-workflow-connect-skip')).not.toBeInTheDocument();
		expect(queryByText('Skip for now')).not.toBeInTheDocument();
	});

	it.each([
		{ service: 'gmail' as const, status: 'Gmail connected' },
		{ service: 'outlook' as const, status: 'Outlook connected' },
		{ service: 'slack' as const, status: 'Slack connected' },
	])(
		'turns the button into a disabled $status status, without the account name',
		({ service, status }) => {
			const { getByTestId, queryByTestId } = renderCard(service, { connected: true });

			expect(getByTestId('first-workflow-connect-done')).toHaveTextContent(status);
			expect(getByTestId('first-workflow-connect-done')).toBeDisabled();
			expect(queryByTestId('first-workflow-connect-button')).not.toBeInTheDocument();
		},
	);

	it('shows an error only after a failed attempt', () => {
		const first = renderCard('gmail');
		expect(first.queryByTestId('first-workflow-connect-error')).not.toBeInTheDocument();
		first.unmount();

		const failed = renderCard('gmail', { hasFailed: true });
		expect(failed.getByTestId('first-workflow-connect-error')).toHaveTextContent(
			"I couldn't connect Gmail",
		);
	});
});
