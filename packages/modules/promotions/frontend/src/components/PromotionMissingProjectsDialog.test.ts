import type { PromotionMissingProject } from '@n8n/api-types';
import { capabilities, capabilityRegistry, type ProjectContext } from '@n8n/frontend-module-sdk';
import { createComponentRenderer, mockedStore } from '@n8n/frontend-test-utils';
import type * as RestApiClient from '@n8n/rest-api-client';
import { ResponseError } from '@n8n/rest-api-client';
import type { IUser } from '@n8n/rest-api-client/api/users';
import { useRolesStore } from '@n8n/stores/roles.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { mock } from 'vitest-mock-extended';

import PromotionMissingProjectsDialog from './PromotionMissingProjectsDialog.vue';

const projectsApi = vi.hoisted(() => ({
	createPublicProject: vi.fn<typeof RestApiClient.createPublicProject>(),
	addProjectMembers: vi.fn<typeof RestApiClient.addProjectMembers>(),
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...projectsApi,
}));

const billing = { id: 'p-billing', name: 'Billing' };
const marketing = { id: 'p-marketing', name: 'Marketing' };
const support = { id: 'p-support', name: 'Support' };

const renderDialog = createComponentRenderer(PromotionMissingProjectsDialog);

const row = (projectId: string) => screen.getByTestId(`promotion-missing-project-${projectId}`);

describe('PromotionMissingProjectsDialog', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		createTestingPinia();
		capabilityRegistry.provide(capabilities.projectContext, mock<ProjectContext>());
	});

	afterEach(() => {
		capabilityRegistry.clear();
	});

	it('keeps the dialog open when a project fails, and retries only that project', async () => {
		projectsApi.createPublicProject.mockImplementation(async (_context, { id }) => {
			if (id === marketing.id) throw new ResponseError('Conflict', { httpStatusCode: 409 });
			if (id === support.id) {
				throw new ResponseError('The project limit is reached', { httpStatusCode: 400 });
			}
			return await mock();
		});
		const { emitted } = renderDialog({
			props: {
				open: true,
				environmentName: 'Development',
				projects: [billing, marketing, support],
			},
		});

		await userEvent.click(await screen.findByRole('checkbox', { name: 'Select all projects' }));
		await userEvent.click(screen.getByRole('button', { name: 'Add 3 missing projects' }));

		expect(await within(row(billing.id)).findByText('Created')).toBeInTheDocument();
		expect(within(row(marketing.id)).getByText('Already exists')).toBeInTheDocument();
		expect(within(row(support.id)).getByText('The project limit is reached')).toBeInTheDocument();
		expect(emitted('update:open')).toBeUndefined();

		projectsApi.createPublicProject.mockResolvedValue(mock());
		await userEvent.click(screen.getByRole('button', { name: 'Retry 1 project' }));

		await waitFor(() => expect(emitted('update:open')).toEqual([[false]]));
		expect(emitted('changed')).toHaveLength(1);
		expect(projectsApi.createPublicProject).toHaveBeenCalledTimes(4);
		expect(projectsApi.createPublicProject).toHaveBeenLastCalledWith(expect.anything(), support);
	});

	it('keeps the project selected when the admin is cleared, and locks the picker once the project is added', async () => {
		mockedStore(useRolesStore).processedProjectRoles = [
			{
				slug: 'project:admin',
				displayName: 'Admin',
				description: null,
				systemRole: false,
				roleType: 'project',
				scopes: [],
				licensed: true,
			},
		];
		mockedStore(useUsersStore).fetchUsers.mockResolvedValue([
			mock<IUser>({
				id: 'u-alice',
				firstName: 'Alice',
				lastName: 'Smith',
				fullName: 'Alice Smith',
				email: 'alice@example.com',
				role: 'global:member',
			}),
		]);
		projectsApi.createPublicProject.mockResolvedValue(mock());
		renderDialog({
			props: { open: true, environmentName: 'Development', projects: [billing, marketing] },
		});

		await screen.findByTestId(`promotion-missing-project-${billing.id}`);
		await userEvent.click(within(row(billing.id)).getByRole('combobox'));
		await userEvent.click(await within(row(billing.id)).findByText('Alice Smith'));

		// The clear icon shows only while the pointer is on the picker.
		const trigger = row(billing.id).querySelector('.select-trigger');
		if (!trigger) throw new Error('Expected the admin picker');
		await userEvent.hover(trigger);
		const clear = row(billing.id).querySelector('.el-select__caret');
		if (!clear) throw new Error('Expected the clear icon');
		await userEvent.click(clear);

		expect(within(row(billing.id)).getByRole('checkbox', { name: 'Billing' })).toBeChecked();
		await userEvent.click(screen.getByRole('button', { name: 'Add 1 missing project' }));

		expect(await within(row(billing.id)).findByText('Created')).toBeInTheDocument();
		expect(projectsApi.addProjectMembers).not.toHaveBeenCalled();
		expect(within(row(billing.id)).getByRole('combobox')).toBeDisabled();
	});

	it('assigns only the admin on retry when the project was created but the admin was not', async () => {
		mockedStore(useRolesStore).processedProjectRoles = [
			{
				slug: 'project:admin',
				displayName: 'Admin',
				description: null,
				systemRole: false,
				roleType: 'project',
				scopes: [],
				licensed: true,
			},
		];
		const alice = mock<IUser>({
			id: 'u-alice',
			firstName: 'Alice',
			lastName: 'Smith',
			fullName: 'Alice Smith',
			email: 'alice@example.com',
			role: 'global:member',
		});
		mockedStore(useUsersStore).fetchUsers.mockResolvedValue([alice]);
		projectsApi.createPublicProject.mockResolvedValue(mock());
		projectsApi.addProjectMembers
			.mockRejectedValueOnce(new Error('Project roles are managed automatically'))
			.mockResolvedValueOnce();
		const { emitted } = renderDialog({
			props: { open: true, environmentName: 'Development', projects: [billing] },
		});

		// Picking the admin selects the project, without a click on its checkbox.
		await screen.findByTestId(`promotion-missing-project-${billing.id}`);
		await userEvent.click(within(row(billing.id)).getByRole('combobox'));
		await userEvent.click(await screen.findByText('Alice Smith'));
		expect(within(row(billing.id)).getByRole('checkbox', { name: 'Billing' })).toBeChecked();
		await userEvent.click(screen.getByRole('button', { name: 'Add 1 missing project' }));

		expect(
			await within(row(billing.id)).findByText(
				"Created, but couldn't assign the project admin: Project roles are managed automatically",
			),
		).toBeInTheDocument();

		await userEvent.click(screen.getByRole('button', { name: 'Retry 1 project' }));

		await waitFor(() => expect(emitted('update:open')).toEqual([[false]]));
		expect(projectsApi.createPublicProject).toHaveBeenCalledTimes(1);
		expect(projectsApi.addProjectMembers).toHaveBeenCalledTimes(2);
		expect(projectsApi.addProjectMembers).toHaveBeenLastCalledWith(expect.anything(), billing.id, [
			{ userId: alice.id, role: 'project:admin' },
		]);
	});

	it('lets an instance admin be picked as the project admin', async () => {
		mockedStore(useRolesStore).processedProjectRoles = [
			{
				slug: 'project:admin',
				displayName: 'Admin',
				description: null,
				systemRole: false,
				roleType: 'project',
				scopes: [],
				licensed: true,
			},
		];
		const ina = mock<IUser>({
			id: 'u-ina',
			firstName: 'Ina',
			lastName: 'Admin',
			fullName: 'Ina Admin',
			email: 'ina@example.com',
			role: 'global:admin',
		});
		mockedStore(useUsersStore).fetchUsers.mockResolvedValue([ina]);
		projectsApi.createPublicProject.mockResolvedValue(mock());
		projectsApi.addProjectMembers.mockResolvedValue();
		const { emitted } = renderDialog({
			props: { open: true, environmentName: 'Development', projects: [billing] },
		});

		await userEvent.click(await screen.findByRole('checkbox', { name: 'Billing' }));
		await userEvent.click(within(row(billing.id)).getByRole('combobox'));
		await userEvent.click(await screen.findByText('Ina Admin'));
		await userEvent.click(screen.getByRole('button', { name: 'Add 1 missing project' }));

		await waitFor(() => expect(emitted('update:open')).toEqual([[false]]));
		expect(projectsApi.addProjectMembers).toHaveBeenCalledWith(expect.anything(), billing.id, [
			{ userId: ina.id, role: 'project:admin' },
		]);
	});

	// Reproduces LIGO-1653: each project row must display its icon next to the project name.
	it('shows each project icon next to its name, falling back to the default icon', async () => {
		const projects: PromotionMissingProject[] = [
			{ ...billing, icon: { type: 'emoji', value: '💰' } },
			{ ...marketing, icon: { type: 'icon', value: 'folder' } },
			support,
		];
		renderDialog({
			props: { open: true, environmentName: 'Development', projects },
		});

		await screen.findByTestId(`promotion-missing-project-${billing.id}`);

		const billingCell = within(row(billing.id)).getAllByRole('cell')[1];
		const billingEmoji = within(billingCell).getByText('💰');
		expect(billingEmoji).toBeVisible();
		expect(billingCell.querySelector('[data-icon]')).toBeNull();
		expect(billingEmoji.compareDocumentPosition(within(billingCell).getByText('Billing'))).toBe(
			Node.DOCUMENT_POSITION_FOLLOWING,
		);

		const marketingCell = within(row(marketing.id)).getAllByRole('cell')[1];
		const marketingIcon = marketingCell.querySelector('[data-icon]');
		expect(marketingIcon).toHaveAttribute('data-icon', 'folder');
		expect(marketingIcon).toBeVisible();
		expect(
			marketingIcon?.compareDocumentPosition(within(marketingCell).getByText('Marketing')),
		).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

		const supportCell = within(row(support.id)).getAllByRole('cell')[1];
		const supportIcon = supportCell.querySelector('[data-icon]');
		expect(supportIcon).toHaveAttribute('data-icon', 'layers');
		expect(supportIcon).toBeVisible();
		expect(supportIcon?.compareDocumentPosition(within(supportCell).getByText('Support'))).toBe(
			Node.DOCUMENT_POSITION_FOLLOWING,
		);
	});
});
