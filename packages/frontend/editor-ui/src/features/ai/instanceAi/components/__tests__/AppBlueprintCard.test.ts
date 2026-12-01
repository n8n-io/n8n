import type { AppBlueprint } from '@n8n/api-types';
import { createComponentRenderer } from '@/__tests__/render';
import { fireEvent } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import AppBlueprintCard from '../AppBlueprintCard.vue';

const blueprint: AppBlueprint = {
	name: 'Weekly planner',
	namespace: 'weekly-planner',
	description: 'Plan the week and track completed tasks.',
	theme: 'both',
	bindings: [
		{
			kind: 'dataTable',
			name: 'Weekly tasks',
			description: 'Stores tasks and their completion status.',
			status: 'existing',
			resourceId: 'table-1',
		},
		{
			kind: 'agent',
			name: 'Planning agent',
			description: 'Answers questions about the weekly plan.',
			status: 'new',
		},
	],
};

const renderComponent = createComponentRenderer(AppBlueprintCard);

const GOOGLE = {
	id: '0190a5d2-6f4b-7c3e-8a1d-2b3c4d5e6f80',
	name: 'Google',
	type: 'oidc' as const,
};
const OKTA = { id: '0190a5d2-6f4b-7c3e-8a1d-2b3c4d5e6f81', name: 'Okta', type: 'oidc' as const };
const googleAuth = {
	provider: 'identityProvider' as const,
	identityProviderId: GOOGLE.id,
	allowedEmailDomains: ['acme.com'],
	previewWithN8n: true,
};

async function selectOption(select: HTMLElement, label: string) {
	const listboxId = select.querySelector('input')?.getAttribute('aria-controls');
	const option = Array.from(
		document.getElementById(listboxId!)?.querySelectorAll('[role="option"]') ?? [],
	).find((element) => element.textContent === label);
	await fireEvent.click(option!);
}

describe('AppBlueprintCard', () => {
	it('starts building with the edited title', async () => {
		const { emitted, getByTestId } = renderComponent({ props: { blueprint } });
		const name = getByTestId('instance-ai-app-blueprint-name');
		await userEvent.clear(name);
		await userEvent.type(name, 'Project planner');

		await userEvent.click(getByTestId('instance-ai-app-blueprint-start'));

		expect(emitted().submit?.[0]).toEqual([
			{
				kind: 'appBlueprint',
				approved: true,
				blueprint: { ...blueprint, name: 'Project planner' },
			},
		]);
	});

	it('shows the app title as the only field', () => {
		const { getByTestId, queryByTestId } = renderComponent({ props: { blueprint } });

		expect(getByTestId('instance-ai-app-blueprint-name')).toHaveValue('Weekly planner');
		expect(queryByTestId('instance-ai-app-blueprint-namespace')).not.toBeInTheDocument();
		expect(queryByTestId('instance-ai-app-blueprint-theme')).not.toBeInTheDocument();
	});

	it('keeps the proposed namespace and theme', async () => {
		const { emitted, getByTestId } = renderComponent({
			props: { blueprint: { ...blueprint, theme: 'dark' } },
		});

		await userEvent.click(getByTestId('instance-ai-app-blueprint-start'));

		expect(emitted().submit?.[0]).toEqual([
			{
				kind: 'appBlueprint',
				approved: true,
				blueprint: { ...blueprint, theme: 'dark' },
			},
		]);
	});

	it('includes optional changes when starting the build', async () => {
		const { emitted, getByTestId } = renderComponent({ props: { blueprint } });
		await userEvent.type(
			getByTestId('instance-ai-app-blueprint-instructions'),
			'Focus on projects.',
		);

		await userEvent.click(getByTestId('instance-ai-app-blueprint-start'));

		expect(emitted().submit?.[0]).toEqual([
			{
				kind: 'appBlueprint',
				approved: true,
				blueprint: { ...blueprint, additionalInstructions: 'Focus on projects.' },
			},
		]);
	});

	it('cancels without starting a build', async () => {
		const { emitted, getByTestId } = renderComponent({ props: { blueprint } });
		await userEvent.clear(getByTestId('instance-ai-app-blueprint-name'));

		await userEvent.click(getByTestId('instance-ai-app-blueprint-cancel'));

		expect(emitted().submit?.[0]).toEqual([{ kind: 'appBlueprint', approved: false, blueprint }]);
	});

	it('disables approval when the app title is empty', async () => {
		const { getByTestId } = renderComponent({ props: { blueprint } });
		await userEvent.clear(getByTestId('instance-ai-app-blueprint-name'));

		expect(getByTestId('instance-ai-app-blueprint-start')).toBeDisabled();
	});

	it('shows that n8n could not create the app', () => {
		const { getByTestId } = renderComponent({
			props: { blueprint, readOnly: true, failed: true },
		});

		expect(getByTestId('instance-ai-app-blueprint-failed')).toHaveTextContent(
			"Couldn't create this app",
		);
	});

	it('shows the title and the instructions placeholder', () => {
		const { getByText, getByPlaceholderText } = renderComponent({ props: { blueprint } });

		expect(getByText('Review the app plan')).toBeVisible();
		expect(
			getByPlaceholderText('Need tweaks? Remove a connection or change what the app shows'),
		).toBeVisible();
	});

	it('shows the description as read-only text', () => {
		const { getByTestId } = renderComponent({ props: { blueprint } });

		expect(getByTestId('instance-ai-app-blueprint-description')).toHaveTextContent(
			blueprint.description,
		);
	});

	it('shows planned bindings as read-only rows', () => {
		const { getAllByTestId, getByText, queryByText } = renderComponent({ props: { blueprint } });

		const bindings = getAllByTestId('instance-ai-app-blueprint-binding');
		expect(bindings).toHaveLength(2);
		expect(bindings[0]).toHaveAttribute('data-binding-kind', 'dataTable');
		expect(bindings[1]).toHaveAttribute('data-binding-kind', 'agent');
		expect(getByText('Weekly tasks')).toBeVisible();
		expect(getByText('Stores tasks and their completion status.')).toBeVisible();
		expect(getByText('Connections')).toBeVisible();
		expect(getByText('Existing')).toBeVisible();
		expect(getByText('To be created')).toBeVisible();
		expect(queryByText('table-1')).not.toBeInTheDocument();
	});

	it('hides the bindings section when none are planned', () => {
		const { queryByText, queryByTestId } = renderComponent({
			props: { blueprint: { ...blueprint, bindings: undefined } },
		});

		expect(queryByText('Connections')).not.toBeInTheDocument();
		expect(queryByTestId('instance-ai-app-blueprint-binding')).not.toBeInTheDocument();
	});

	it('is read-only after resolution', () => {
		const resolvedBlueprint = { ...blueprint, additionalInstructions: 'Use compact cards.' };
		const { getByTestId, queryByTestId } = renderComponent({
			props: { blueprint: resolvedBlueprint, readOnly: true },
		});

		expect(getByTestId('instance-ai-app-blueprint-name')).toBeDisabled();
		expect(getByTestId('instance-ai-app-blueprint-instructions')).toBeDisabled();
		expect(getByTestId('instance-ai-app-blueprint-instructions')).toHaveValue('Use compact cards.');
		expect(queryByTestId('instance-ai-app-blueprint-start')).not.toBeInTheDocument();
	});

	describe('sign-in', () => {
		it('hides the sign-in when the instance has no providers', () => {
			const { queryByTestId } = renderComponent({ props: { blueprint } });

			expect(queryByTestId('instance-ai-app-blueprint-sign-in')).not.toBeInTheDocument();
		});

		it('keeps the proposed provider and domains', async () => {
			const { emitted, getByTestId } = renderComponent({
				props: { blueprint: { ...blueprint, auth: googleAuth }, identityProviders: [GOOGLE, OKTA] },
			});

			expect(getByTestId('instance-ai-app-blueprint-sign-in-domains')).toHaveValue('acme.com');
			await userEvent.click(getByTestId('instance-ai-app-blueprint-start'));

			expect(emitted().submit?.[0]).toEqual([
				{ kind: 'appBlueprint', approved: true, blueprint: { ...blueprint, auth: googleAuth } },
			]);
		});

		it('starts building with the provider and domains that the user picks', async () => {
			const { emitted, getByTestId } = renderComponent({
				props: { blueprint, identityProviders: [GOOGLE, OKTA] },
			});

			await selectOption(getByTestId('instance-ai-app-blueprint-sign-in'), 'Okta');
			await userEvent.type(
				getByTestId('instance-ai-app-blueprint-sign-in-domains'),
				'Acme.com, example.org',
			);
			await userEvent.click(getByTestId('instance-ai-app-blueprint-start'));

			expect(emitted().submit?.[0]).toEqual([
				{
					kind: 'appBlueprint',
					approved: true,
					blueprint: {
						...blueprint,
						auth: {
							...googleAuth,
							identityProviderId: OKTA.id,
							allowedEmailDomains: ['acme.com', 'example.org'],
						},
					},
				},
			]);
		});

		it('switches back to n8n sign-in', async () => {
			const { emitted, getByTestId, queryByTestId } = renderComponent({
				props: { blueprint: { ...blueprint, auth: googleAuth }, identityProviders: [GOOGLE] },
			});

			await selectOption(getByTestId('instance-ai-app-blueprint-sign-in'), 'n8n account');
			expect(queryByTestId('instance-ai-app-blueprint-sign-in-domains')).not.toBeInTheDocument();
			await userEvent.click(getByTestId('instance-ai-app-blueprint-start'));

			expect(emitted().submit?.[0]).toEqual([{ kind: 'appBlueprint', approved: true, blueprint }]);
		});
	});
});
