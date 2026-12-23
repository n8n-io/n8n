import { createTestingPinia } from '@pinia/testing';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ServiceAccountCredentialResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@/__tests__/render';
import ClientSecretsTable from '@/features/settings/users/components/ClientSecretsTable.vue';

const credential = (
	id: string,
	overrides: Partial<ServiceAccountCredentialResponse> = {},
): ServiceAccountCredentialResponse => ({
	id,
	name: `Secret ${id}`,
	type: 'client_secret',
	status: 'active',
	createdAt: '2026-12-01T10:00:00.000Z',
	createdBy: null,
	lastUsedAt: null,
	expiresAt: null,
	revokedAt: null,
	revokedBy: null,
	...overrides,
});

const renderComponent = createComponentRenderer(ClientSecretsTable, {
	pinia: createTestingPinia(),
});

describe('ClientSecretsTable', () => {
	it('shows who created a secret, and the date and the time of its last use', () => {
		const lastUsedAt = new Date(2026, 11, 18, 7, 28).toISOString();
		renderComponent({
			props: {
				credentials: [
					credential('c1', {
						createdBy: {
							id: 'u-1',
							firstName: 'Jan',
							lastName: 'Ostrowka',
							email: 'jan@example.com',
						},
						lastUsedAt,
					}),
					credential('c2'),
				],
			},
		});

		expect(screen.getByTestId('client-secret-created-by-c1')).toHaveTextContent('by Jan Ostrowka');
		expect(screen.queryByTestId('client-secret-created-by-c2')).not.toBeInTheDocument();
		expect(screen.getByText('18 Dec 2026')).toBeInTheDocument();
		expect(screen.getByTestId('client-secret-last-used-time-c1')).toHaveTextContent('07:28');
		expect(screen.queryByTestId('client-secret-last-used-time-c2')).not.toBeInTheDocument();
	});

	it('shows the status of each secret', () => {
		renderComponent({
			props: {
				credentials: [
					credential('c1'),
					credential('c2', { status: 'expired', expiresAt: '2026-12-02T10:00:00.000Z' }),
					credential('c3', { status: 'revoked', revokedAt: '2026-12-03T10:00:00.000Z' }),
				],
			},
		});

		expect(screen.getByTestId('client-secret-status-c1')).toHaveTextContent('Active');
		expect(screen.getByTestId('client-secret-status-c2')).toHaveTextContent('Expired');
		expect(screen.getByTestId('client-secret-status-c3')).toHaveTextContent('Revoked');
	});

	it('shows the creation date, the expiry, and Never when there is none', () => {
		renderComponent({
			props: {
				credentials: [
					credential('c1', { expiresAt: '2027-03-04T10:00:00.000Z' }),
					credential('c2'),
				],
			},
		});

		expect(screen.getAllByText('1 Dec 2026')).toHaveLength(2);
		expect(screen.getByText('4 Mar 2027')).toBeInTheDocument();
		// c2 never expires and was never used.
		expect(screen.getAllByText('Never').length).toBeGreaterThanOrEqual(2);
	});

	it('offers a revoke only for an active secret', async () => {
		const { emitted } = renderComponent({
			props: {
				credentials: [
					credential('c1'),
					credential('c2', { status: 'revoked', revokedAt: '2026-12-03T10:00:00.000Z' }),
				],
			},
		});

		expect(screen.queryByTestId('revoke-client-secret-c2')).not.toBeInTheDocument();
		await userEvent.click(screen.getByTestId('revoke-client-secret-c1'));

		expect(emitted().revoke).toEqual([[expect.objectContaining({ id: 'c1' })]]);
	});
});
