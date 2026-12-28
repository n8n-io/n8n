import type { InstanceExecutionLimitDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';
import { createPinia } from 'pinia';
import { ref } from 'vue';
import { EXECUTION_LIMITS_VIEW } from '../execution-limits.constants';
import InstancePolicyView from './InstancePolicyView.vue';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ push }),
}));

const executionLimitsAccess = vi.hoisted(() => ({ canUpdate: true }));
vi.mock('../composables/useExecutionLimitsAccess', () => ({
	useExecutionLimitsAccess: () => ({
		canUpdateExecutionLimits: ref(executionLimitsAccess.canUpdate),
	}),
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/rest-api-client')>()),
	makeRestApiRequest: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => {
	const showError = vi.fn();
	const showMessage = vi.fn();
	return { useToast: () => ({ showError, showMessage }) };
});

const renderView = createComponentRenderer(InstancePolicyView);

function putBodies() {
	return vi
		.mocked(makeRestApiRequest)
		.mock.calls.filter(([, method]) => method === 'PUT')
		.map(([, , , body]) => body);
}

async function render(stored: InstanceExecutionLimitDto, put?: () => Promise<unknown>) {
	vi.mocked(makeRestApiRequest).mockImplementation(async (_context, method, _url, body) => {
		if (method === 'GET') return stored;
		if (put) return await put();
		return body;
	});
	const result = renderView({ pinia: createPinia() });
	await waitFor(() => expect(result.getByRole('radio', { name: 'Monthly' })).toBeInTheDocument());
	return result;
}

describe('InstancePolicyView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		executionLimitsAccess.canUpdate = true;
	});

	it('shows the period and the hard limit from the server', async () => {
		const { getByRole, getByText, getByTestId, queryByTestId } = await render({
			periodUnit: 'month',
			maxExecutions: 1000,
		});

		expect(getByRole('heading', { name: 'Instance policy' })).toBeInTheDocument();
		expect(getByTestId('instance-policy-badge')).toHaveTextContent('Applies to all');
		expect(queryByTestId('instance-policy-preview-badge')).not.toBeInTheDocument();
		expect(
			getByText('One limit on total executions across the whole instance.'),
		).toBeInTheDocument();
		expect(getByRole('radio', { name: 'Monthly' })).toBeChecked();
		expect(getByRole('spinbutton', { name: 'Hard limit' })).toHaveValue('1,000');
	});

	it('returns to Workflow limits from the back link', async () => {
		const { getByRole } = await render({ periodUnit: 'month', maxExecutions: 1000 });

		await userEvent.click(getByRole('button', { name: 'Workflow limits' }));

		expect(push).toHaveBeenCalledExactlyOnceWith({ name: EXECUTION_LIMITS_VIEW });
	});

	it('saves the changed limit and shows the saved value', async () => {
		const { getByRole, queryByTestId } = await render({ periodUnit: 'month', maxExecutions: 1000 });
		const hardLimit = getByRole('spinbutton', { name: 'Hard limit' });

		await userEvent.clear(hardLimit);
		await userEvent.type(hardLimit, '2000');
		await userEvent.click(getByRole('button', { name: 'Save limits' }));

		expect(putBodies()).toEqual([{ periodUnit: 'month', maxExecutions: 2000 }]);
		await waitFor(() => expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument());
		expect(hardLimit).toHaveValue('2,000');
		expect(useToast().showMessage).toHaveBeenCalledExactlyOnceWith({
			type: 'success',
			title: 'Production executions limit updated',
		});
	});

	it('sends no maximum and keeps the period when the hard limit is cleared', async () => {
		const { getByRole } = await render({ periodUnit: 'week', maxExecutions: 1000 });

		await userEvent.click(getByRole('button', { name: 'Remove limit' }));
		await userEvent.click(getByRole('button', { name: 'Save limits' }));

		await waitFor(() => expect(putBodies()).toEqual([{ periodUnit: 'week', maxExecutions: null }]));
		expect(useToast().showMessage).toHaveBeenCalledExactlyOnceWith({
			type: 'success',
			title: 'Production executions limit removed',
		});
	});

	it('removes the instance limits only after the confirmation and resets the draft', async () => {
		const { getByRole, queryByRole } = await render({ periodUnit: 'month', maxExecutions: 1000 });

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));
		await userEvent.click(getByRole('button', { name: 'Remove instance limits' }));
		const dialog = getByRole('dialog', { name: 'Remove instance limits?' });
		expect(dialog).toHaveTextContent(
			'This removes the limits set on the instance policy. Project policies keep their limits.',
		);
		expect(putBodies()).toEqual([]);

		await userEvent.click(within(dialog).getByRole('button', { name: 'Remove instance limits' }));

		await waitFor(() =>
			expect(putBodies()).toEqual([{ periodUnit: 'month', maxExecutions: null }]),
		);
		await waitFor(() => expect(queryByRole('dialog')).not.toBeInTheDocument());
		expect(getByRole('radio', { name: 'Monthly' })).toBeChecked();
		expect(queryByRole('button', { name: 'Remove instance limits' })).not.toBeInTheDocument();
		expect(useToast().showMessage).toHaveBeenCalledExactlyOnceWith({
			type: 'success',
			title: 'Instance limits removed',
		});
	});

	it('sends nothing when the removal is cancelled', async () => {
		const { getByRole, queryByRole } = await render({ periodUnit: 'month', maxExecutions: 1000 });

		await userEvent.click(getByRole('button', { name: 'Remove instance limits' }));
		await userEvent.click(getByRole('button', { name: 'Cancel' }));

		await waitFor(() => expect(queryByRole('dialog')).not.toBeInTheDocument());
		expect(putBodies()).toEqual([]);
	});

	it('hides the remove button when the instance policy has no maximum', async () => {
		const { queryByRole } = await render({ periodUnit: 'month', maxExecutions: null });

		expect(queryByRole('button', { name: 'Remove instance limits' })).not.toBeInTheDocument();
	});

	it('shows the saved limit as read-only without the update scope', async () => {
		executionLimitsAccess.canUpdate = false;
		const { getByRole, queryByRole } = await render({ periodUnit: 'month', maxExecutions: 1000 });

		expect(getByRole('radio', { name: 'Monthly' })).toBeChecked();
		expect(getByRole('radio', { name: 'Monthly' })).toBeDisabled();
		expect(getByRole('spinbutton', { name: 'Hard limit' })).toHaveValue('1,000');
		expect(getByRole('spinbutton', { name: 'Hard limit' })).toBeDisabled();
		expect(queryByRole('button', { name: 'Remove instance limits' })).not.toBeInTheDocument();
		expect(queryByRole('button', { name: 'Remove limit' })).not.toBeInTheDocument();
	});

	it('shows the API error in a toast and keeps the draft when the save fails', async () => {
		const error = new Error('Limit too high');
		const { getByRole, getByText } = await render(
			{ periodUnit: 'month', maxExecutions: 1000 },
			async () => await Promise.reject(error),
		);

		await userEvent.click(getByRole('radio', { name: 'Weekly' }));
		await userEvent.click(getByRole('button', { name: 'Save limits' }));

		await waitFor(() =>
			expect(useToast().showError).toHaveBeenCalledExactlyOnceWith(
				error,
				'Could not save the instance limits',
			),
		);
		expect(getByRole('radio', { name: 'Weekly' })).toBeChecked();
		expect(getByText('Unsaved changes')).toBeInTheDocument();
		expect(useToast().showMessage).not.toHaveBeenCalled();
	});

	it('shows the API error in a toast when the instance limit cannot be loaded', async () => {
		const error = new Error('Network error');
		vi.mocked(makeRestApiRequest).mockRejectedValue(error);
		renderView({ pinia: createPinia() });

		await waitFor(() =>
			expect(useToast().showError).toHaveBeenCalledExactlyOnceWith(
				error,
				'Could not load the instance limits',
			),
		);
	});
});
