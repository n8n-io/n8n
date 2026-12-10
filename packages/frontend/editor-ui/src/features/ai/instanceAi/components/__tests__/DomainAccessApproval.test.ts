import { createTestingPinia } from '@pinia/testing';
import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import DomainAccessApproval from '../DomainAccessApproval.vue';

const render = createComponentRenderer(DomainAccessApproval, { pinia: createTestingPinia() });

describe('DomainAccessApproval', () => {
	it('emits the approved domain access decision as a confirm body', async () => {
		const { getByTestId, emitted } = render({
			props: { url: 'https://example.com/a', host: 'example.com' },
		});

		await fireEvent.click(getByTestId('domain-access-allow-once'));

		expect(emitted().decide).toEqual([
			[{ kind: 'domainAccessApprove', domainAccessAction: 'allow_once' }],
		]);
	});

	it('emits a denied web search as a deny body', async () => {
		const { getByTestId, emitted } = render({ props: { query: 'n8n release notes' } });

		await fireEvent.click(getByTestId('domain-access-deny'));

		expect(emitted().decide).toEqual([[{ kind: 'domainAccessDeny' }]]);
	});

	it('shows why the "Approve for me" mode asks, below the URL', () => {
		const { getByText, getByTestId } = render({
			props: {
				url: 'https://example.com/a?name=Ada',
				host: 'example.com',
				askReason: { kind: 'judge', text: 'The URL holds data from the conversation.' },
			},
		});

		expect(getByText('https://example.com/a?name=Ada')).toBeVisible();
		expect(getByTestId('approval-ask-reason')).toHaveTextContent(
			'The URL holds data from the conversation.',
		);
	});

	it('lists every request when one decision covers several domains', async () => {
		const requests = [
			{ url: 'https://api.example.com/a', host: 'api.example.com' },
			{ url: 'https://other.example.org/b', host: 'other.example.org' },
		];
		const { getByText, getByTestId, emitted } = render({
			props: { ...requests[0], requests },
		});

		expect(getByText('Allow n8n Assistant to access 2 domains?')).toBeVisible();
		expect(
			getByText(/https:\/\/api\.example\.com\/a\s+https:\/\/other\.example\.org\/b/),
		).toBeVisible();
		expect(getByTestId('domain-access-allow-domain')).toHaveTextContent(
			'Always allow these domains',
		);

		await fireEvent.click(getByTestId('domain-access-allow-domain'));

		expect(emitted().decide).toEqual([
			[{ kind: 'domainAccessApprove', domainAccessAction: 'allow_domain' }],
		]);
	});

	it('names the domain when every request goes to the same one', () => {
		const requests = [
			{ url: 'https://api.example.com/a', host: 'api.example.com' },
			{ url: 'https://api.example.com/b', host: 'api.example.com' },
		];
		const { getByText } = render({ props: { ...requests[0], requests } });

		expect(getByText('Allow n8n Assistant to access api.example.com?')).toBeVisible();
		expect(
			getByText(/https:\/\/api\.example\.com\/a\s+https:\/\/api\.example\.com\/b/),
		).toBeVisible();
	});

	it('offers only a one-time approval when a request has a runtime destination', async () => {
		const requests = [
			{ url: 'https://api.example.com/a', host: 'api.example.com' },
			{ url: '={{ $json.url }}' },
		];
		const { getByText, getByTestId, queryByTestId, emitted } = render({
			props: { ...requests[0], requests },
		});

		expect(getByText('Allow n8n Assistant to send these requests?')).toBeVisible();
		expect(getByText(/https:\/\/api\.example\.com\/a\s+=\{\{ \$json\.url \}\}/)).toBeVisible();
		expect(queryByTestId('domain-access-allow-domain')).not.toBeInTheDocument();

		await fireEvent.click(getByTestId('domain-access-allow-once'));

		expect(emitted().decide).toEqual([
			[{ kind: 'domainAccessApprove', domainAccessAction: 'allow_once' }],
		]);
	});

	it('shows no reason without one', () => {
		const { getByText, queryByTestId } = render({ props: { query: 'n8n release notes' } });

		expect(getByText('n8n release notes')).toBeVisible();
		expect(queryByTestId('approval-ask-reason')).not.toBeInTheDocument();
	});
});
