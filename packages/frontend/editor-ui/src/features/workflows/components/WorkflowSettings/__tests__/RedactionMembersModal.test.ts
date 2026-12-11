import { flushPromises } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import type { RoleProjectMembersResponse } from '@n8n/api-types';
import { useRolesStore } from '@n8n/stores/roles.store';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, type MockedStore } from '@/__tests__/utils';
import RedactionMembersModal from '@/features/workflows/components/WorkflowSettings/RedactionMembersModal.vue';

const renderComponent = createComponentRenderer(RedactionMembersModal);

const MEMBERS: RoleProjectMembersResponse = {
	members: [
		{
			userId: 'user-1',
			kind: 'person',
			firstName: 'Ada',
			lastName: 'Lovelace',
			email: 'ada@example.com',
			role: 'project:admin',
		},
		{
			userId: 'user-2',
			kind: 'person',
			firstName: 'Grace',
			lastName: 'Hopper',
			email: 'grace@example.com',
			role: 'project:admin',
		},
	],
};

describe('RedactionMembersModal', () => {
	let rolesStore: MockedStore<typeof useRolesStore>;

	beforeEach(() => {
		createTestingPinia({ stubActions: false });
		rolesStore = mockedStore(useRolesStore);
		rolesStore.fetchRoleProjectMembers = vi.fn().mockResolvedValue(MEMBERS);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('lists the project admins of the project when it opens', async () => {
		const rendered = renderComponent({ props: { open: true, projectId: 'project-7' } });
		await flushPromises();

		expect(rolesStore.fetchRoleProjectMembers).toHaveBeenCalledWith('project:admin', 'project-7');
		expect(rendered.getByText('Users who can edit data redaction settings')).toBeVisible();
		expect(rendered.getByText('ada@example.com')).toBeVisible();
		expect(rendered.getByText('grace@example.com')).toBeVisible();
	});

	it('loads nothing while it is closed', async () => {
		const rendered = renderComponent({ props: { open: false, projectId: 'project-7' } });
		await flushPromises();

		expect(rolesStore.fetchRoleProjectMembers).not.toHaveBeenCalled();
		expect(rendered.queryByText('Users who can edit data redaction settings')).toBeNull();
	});

	it('loads the members each time it opens', async () => {
		const rendered = renderComponent({ props: { open: false, projectId: 'project-7' } });

		await rendered.rerender({ open: true });
		await flushPromises();
		await rendered.rerender({ open: false });
		await rendered.rerender({ open: true });
		await flushPromises();

		expect(rolesStore.fetchRoleProjectMembers).toHaveBeenCalledTimes(2);
	});

	it('shows no member until the list arrives', async () => {
		let resolveMembers: (value: RoleProjectMembersResponse) => void = () => {};
		rolesStore.fetchRoleProjectMembers = vi.fn().mockReturnValue(
			new Promise<RoleProjectMembersResponse>((resolve) => {
				resolveMembers = resolve;
			}),
		);

		const rendered = renderComponent({ props: { open: true, projectId: 'project-7' } });
		await flushPromises();
		expect(rendered.queryByText('ada@example.com')).toBeNull();

		resolveMembers(MEMBERS);
		await flushPromises();
		expect(rendered.getByText('ada@example.com')).toBeVisible();
	});

	it('asks to close when the user goes back', async () => {
		const rendered = renderComponent({ props: { open: true, projectId: 'project-7' } });
		await flushPromises();

		await userEvent.click(rendered.getByRole('button', { name: 'Back' }));

		expect(rendered.emitted('update:open')).toEqual([[false]]);
	});
});
