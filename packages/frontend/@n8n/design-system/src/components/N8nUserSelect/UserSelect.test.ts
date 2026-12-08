import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import { defineComponent, ref } from 'vue';

import N8nUserSelect from '.';
import { createComponentRenderer } from '../../__tests__/render';
import type { IUser } from '../../types/user';

const renderComponent = createComponentRenderer(N8nUserSelect);

const getRenderedOptions = async () => {
	const dropdown = await waitFor(() => screen.getByRole('listbox'));
	expect(dropdown).toBeInTheDocument();
	return dropdown.querySelectorAll('[role="option"]');
};

const filterInput = async (filterText: string) => {
	const input = screen.getByRole('combobox');
	await userEvent.click(input);
	// Set the query in one input event. Per-character events repeat filtering and DOM updates.
	await fireEvent.update(input, filterText);
};

const sampleUsers: IUser[] = [
	{
		id: 'u1',
		email: 'alice@example.com',
		firstName: 'Alice',
		lastName: 'Smith',
		fullName: 'Alice Smith',
		isOwner: true,
		isPendingUser: false,
		disabled: false,
		signInType: 'email',
	},
	{
		id: 'u2',
		email: 'bob@example.com',
		firstName: 'Bob',
		lastName: 'Johnson',
		fullName: 'Bob Johnson',
		isOwner: true,
		isPendingUser: false,
		disabled: false,
		signInType: 'email',
	},
	{
		id: 'u3',
		email: 'charlie@example.com',
		firstName: 'Charlie',
		lastName: 'Brown',
		fullName: 'Charlie Brown',
		isOwner: true,
		isPendingUser: false,
		disabled: false,
		signInType: 'email',
	},
	{
		id: 'u4',
		email: 'dave@example.com',
		firstName: 'Dave',
		lastName: 'Smith',
		fullName: 'Dave Smith',
		isOwner: true,
		isPendingUser: false,
		disabled: false,
		signInType: 'email',
	},
	{
		id: 'u5',
		email: 'eve@example.com',
		isOwner: true,
		isPendingUser: false,
		disabled: false,
		signInType: 'email',
	},
	{
		id: 'u6',
		email: 'frank@example.com',
		fullName: 'Frank Castle',
		isOwner: true,
		isPendingUser: false,
		disabled: false,
		signInType: 'email',
	},
	{
		id: 'u7',
		email: 'gina@example.com',
		firstName: 'Gina',
		lastName: 'Davis',
		fullName: 'Gina Davis',
		isOwner: true,
		isPendingUser: false,
		disabled: false,
		signInType: 'email',
	},
];

describe('UserSelect', () => {
	it('should render user select with all users (even pending ones)', async () => {
		const { getByRole } = renderComponent({
			props: {
				users: sampleUsers,
			},
		});

		// ACT
		const selectInput = getByRole('combobox'); // Find the select input
		expect(selectInput).toBeInTheDocument();

		// Simulate clicking the select input to open the dropdown
		await userEvent.click(selectInput);

		// ASSERT
		// Wait for the dropdown to appear in the DOM
		const options = await getRenderedOptions();
		expect(options).toHaveLength(sampleUsers.length);
	});

	it('filters users by full name (case-insensitive)', async () => {
		renderComponent({
			props: {
				users: sampleUsers,
			},
		});

		await filterInput('alice');
		await waitFor(async () => {
			const options = await getRenderedOptions();
			expect(options.length).toBe(1);
			expect(options[0]).toHaveAttribute('id', 'user-select-option-id-u1');
		});

		await userEvent.click(document.body);

		await filterInput('SMITH');
		await waitFor(async () => {
			const options = await getRenderedOptions();
			expect(options.length).toBe(2); // Alice Smith, Dave Smith
			expect(Array.from(options).map((o) => o.getAttribute('id'))).toEqual([
				'user-select-option-id-u1',
				'user-select-option-id-u4',
			]); // Sorted by first name
		});
	});

	it.each([
		{ query: 'alice@example.com', expectedIds: ['u1'] },
		{ query: 'Example.com', expectedIds: [] },
		{ query: 'example.com', expectedIds: sampleUsers.map((user) => user.id) },
	])(
		'filters users by email with the case-sensitive query "$query"',
		async ({ query, expectedIds }) => {
			renderComponent({ props: { users: sampleUsers } });

			await filterInput(query);

			if (expectedIds.length === 0) {
				await waitFor(() => {
					expect(screen.getByText('No matching users')).toBeVisible();
					expect(screen.queryAllByRole('option')).toHaveLength(0);
				});
				return;
			}

			await waitFor(async () => {
				const options = await getRenderedOptions();
				expect(options).toHaveLength(expectedIds.length);
				expect(Array.from(options, (option) => option.id)).toEqual(
					expect.arrayContaining(expectedIds.map((id) => `user-select-option-id-${id}`)),
				);
			});
		},
	);

	it('filters by full name and email and sorts by last name', async () => {
		const specificUsers: IUser[] = [
			{
				id: 's1',
				email: 'test@email.com',
				fullName: 'Alice TestName',
				isOwner: true,
				isPendingUser: false,
				disabled: false,
				signInType: 'email',
			},
			{
				id: 's2',
				email: 'alice@another.com',
				fullName: 'Bob Something',
				isOwner: true,
				isPendingUser: false,
				disabled: false,
				signInType: 'email',
			},
		];
		renderComponent({
			props: {
				users: specificUsers,
			},
		});
		await filterInput('alice'); // Should match "Alice TestName" by fullName and "Bob Something" by email
		await waitFor(async () => {
			const options = await getRenderedOptions();
			expect(options.length).toBe(2);
			expect(Array.from(options).map((o) => o.getAttribute('id'))).toEqual([
				'user-select-option-id-s2',
				'user-select-option-id-s1',
			]);
		});
	});

	it('excludes users without an email from filtered results', async () => {
		const usersWithNoEmail: IUser[] = [
			sampleUsers[0], // Alice
			{
				id: 'noemail',
				fullName: 'No Email User',
				isOwner: true,
				isPendingUser: false,
				disabled: false,
				signInType: 'email',
			},
		];
		const { getByRole } = renderComponent({
			props: {
				users: usersWithNoEmail,
			},
		});

		const selectInput = getByRole('combobox');
		expect(selectInput).toBeInTheDocument();

		await userEvent.click(selectInput);

		await waitFor(async () => {
			const options = await getRenderedOptions();
			expect(options.length).toBe(1);
			expect(options[0]).toHaveAttribute('id', 'user-select-option-id-u1');
		});

		await filterInput('No Email User'); // Try to filter by name
		await waitFor(() => {
			expect(screen.getByText('No matching users')).toBeVisible();
			expect(screen.queryAllByRole('option')).toHaveLength(0);
		});
	});

	it('excludes users in ignoreIds from filtered results', async () => {
		const { getByRole } = renderComponent({
			props: {
				users: sampleUsers,
				ignoreIds: ['u1', 'u3'], // Exclude Alice and Bob
			},
		});

		const selectInput = getByRole('combobox');
		expect(selectInput).toBeInTheDocument();

		await userEvent.click(selectInput);

		await waitFor(async () => {
			const options = await getRenderedOptions();
			expect(options.length).toBe(5);
		});

		await userEvent.click(document.body);

		await filterInput('smith'); // Would normally match Alice Smith (u1) and Dave Smith (u4)
		await waitFor(async () => {
			const options = await getRenderedOptions();
			expect(options.length).toBe(1);
			expect(options[0]).toHaveAttribute('id', 'user-select-option-id-u4'); // Only Dave Smith
		});
	});

	it('sorts users by lastName, then firstName, then email', async () => {
		const usersToSort: IUser[] = [
			{
				id: 'a',
				email: 'zeta@example.com',
				firstName: 'Zeta',
				lastName: 'Able',
				fullName: 'Zeta Able',
				isOwner: true,
				isPendingUser: false,
				disabled: false,
				signInType: 'email',
			},
			{
				id: 'b',
				email: 'alpha@example.com',
				firstName: 'Alpha',
				lastName: 'Baker',
				fullName: 'Alpha Baker',
				isOwner: true,
				isPendingUser: false,
				disabled: false,
				signInType: 'email',
			},
			{
				id: 'c',
				email: 'beta@example.com',
				firstName: 'Beta',
				lastName: 'Able',
				fullName: 'Beta Able',
				isOwner: true,
				isPendingUser: false,
				disabled: false,
				signInType: 'email',
			},
			{
				id: 'd',
				email: 'gamma@example.com',
				firstName: 'Gamma',
				lastName: 'Able',
				fullName: 'Gamma Able',
				isOwner: true,
				isPendingUser: false,
				disabled: false,
				signInType: 'email',
			},
			{
				id: 'e',
				email: 'delta@example.com',
				isOwner: true,
				isPendingUser: false,
				disabled: false,
				signInType: 'email',
			}, // No names, sort by email
			{
				id: 'f',
				email: 'charlie@example.com',
				firstName: 'Charlie',
				lastName: 'Baker',
				fullName: 'Charlie Baker',
				isOwner: true,
				isPendingUser: false,
				disabled: false,
				signInType: 'email',
			},
		];
		const { getByRole } = renderComponent({
			props: {
				users: usersToSort,
			},
		});

		const selectInput = getByRole('combobox');
		expect(selectInput).toBeInTheDocument();

		await userEvent.click(selectInput);

		const dropdown = await waitFor(() => getByRole('listbox'));
		expect(dropdown).toBeInTheDocument();
		const options = dropdown.querySelectorAll('[role="option"]');
		const sortedIds = Array.from(options).map((option) => option.getAttribute('id'));

		expect(sortedIds).toEqual([
			'user-select-option-id-c',
			'user-select-option-id-e',
			'user-select-option-id-d',
			'user-select-option-id-a',
			'user-select-option-id-b',
			'user-select-option-id-f',
		]);
	});

	it('should not apply client-side filtering in remote mode', async () => {
		// In remote mode, the component should display all provided users
		// without filtering them locally, even if they don't match the filter term
		const { getByRole, rerender } = renderComponent({
			props: {
				users: sampleUsers, // All users
				remote: true,
			},
		});

		const selectInput = getByRole('combobox');
		await userEvent.click(selectInput);

		// All users should be visible initially
		const initialOptions = await getRenderedOptions();
		expect(initialOptions.length).toBe(sampleUsers.length);

		// Re-render with filtered users (simulating what the parent would do after remote search)
		await rerender({
			users: [sampleUsers[0]], // Only Alice after "remote" filtering
			remote: true,
		});

		// Should now only show the filtered user provided by parent
		await waitFor(async () => {
			const options = await getRenderedOptions();
			expect(options.length).toBe(1);
			expect(options[0]).toHaveAttribute('id', 'user-select-option-id-u1');
		});
	});

	it('should respect ignoreIds in remote mode', async () => {
		const remoteMethodMock = vi.fn();
		const { getByRole } = renderComponent({
			props: {
				users: sampleUsers.slice(0, 3), // Alice, Bob, Charlie
				remote: true,
				remoteMethod: remoteMethodMock,
				ignoreIds: ['u1'], // Exclude Alice
			},
		});

		const selectInput = getByRole('combobox');
		await userEvent.click(selectInput);

		// Should exclude ignored user even in remote mode
		await waitFor(async () => {
			const options = await getRenderedOptions();
			expect(options.length).toBe(2); // Bob and Charlie only
			const optionIds = Array.from(options).map((o) => o.getAttribute('id'));
			expect(optionIds).not.toContain('user-select-option-id-u1');
		});
	});

	it('accepts typing for the next user after selecting a user without another click', async () => {
		const user = userEvent.setup();
		const remoteMethod = vi.fn();
		const onAddMember = vi.fn();
		// IAM-1904: Project settings removes each added user and leaves modelValue empty.
		const memberPicker = defineComponent({
			components: { N8nUserSelect },
			setup() {
				const users = ref(sampleUsers);
				const addMember = (userId: string) => {
					onAddMember(userId);
					users.value = users.value.filter((member) => member.id !== userId);
				};
				return { users, addMember, remoteMethod };
			},
			template:
				'<N8nUserSelect :users="users" remote :remote-method="remoteMethod" @update:model-value="addMember" />',
		});
		const { getByRole } = createComponentRenderer(memberPicker)({});
		const input = getByRole('combobox');

		await user.click(input);
		await user.keyboard('alice');
		expect(input).toHaveValue('alice');
		await waitFor(() => expect(remoteMethod).toHaveBeenLastCalledWith('alice'));
		await user.hover(getByRole('option', { name: /Alice Smith/ }));
		await user.keyboard('{Enter}');
		expect(onAddMember).toHaveBeenCalledExactlyOnceWith('u1');
		await waitFor(() => expect(input).toHaveValue(''));
		expect(input).toHaveFocus();

		// Type into the current focus. Clicking the input again hides the regression.
		await user.keyboard('bob');
		expect(input).toHaveValue('bob');
		await waitFor(() => expect(remoteMethod).toHaveBeenLastCalledWith('bob'));
		await user.hover(getByRole('option', { name: /Bob Johnson/ }));
		await user.keyboard('{Enter}');
		expect(onAddMember).toHaveBeenNthCalledWith(2, 'u2');
		expect(onAddMember).toHaveBeenCalledTimes(2);
	});

	it('closes the dropdown and keeps the selected user when the parent updates the value', async () => {
		const picker = defineComponent({
			components: { N8nUserSelect },
			setup() {
				return { users: sampleUsers, selected: ref('') };
			},
			template: '<N8nUserSelect v-model="selected" :users="users" />',
		});
		const { getByRole, queryByRole } = createComponentRenderer(picker)({});

		await userEvent.click(getByRole('combobox'));
		await userEvent.click(getByRole('option', { name: /Alice Smith/ }));

		await waitFor(() => {
			expect(queryByRole('listbox')).not.toBeInTheDocument();
			expect(getByRole('combobox')).toHaveValue('Alice Smith (alice@example.com)');
		});
	});

	it('allows the action picker to close with Escape after a selection', async () => {
		const user = userEvent.setup();
		const picker = defineComponent({
			components: { N8nUserSelect },
			setup() {
				const users = ref(sampleUsers);
				const removeUser = (id: string) => {
					users.value = users.value.filter((user) => user.id !== id);
				};
				return { users, removeUser };
			},
			template: '<N8nUserSelect :users="users" @update:model-value="removeUser" />',
		});
		const { getByRole, queryByRole } = createComponentRenderer(picker)({});
		await user.click(getByRole('combobox'));
		await user.click(getByRole('option', { name: /Alice Smith/ }));
		expect(getByRole('combobox')).toHaveFocus();
		expect(getByRole('listbox')).toBeVisible();

		await user.keyboard('{Escape}');

		await waitFor(() => expect(queryByRole('listbox')).not.toBeInTheDocument());
	});

	it('keeps the dropdown closed while the parent saves the selected user', async () => {
		const picker = defineComponent({
			components: { N8nUserSelect },
			props: { selectedUser: String },
			setup() {
				return { users: sampleUsers };
			},
			template: '<N8nUserSelect :model-value="selectedUser" :users="users" />',
		});
		const { getByRole, queryByRole, rerender } = createComponentRenderer(picker)({
			props: { selectedUser: '' },
		});

		await userEvent.click(getByRole('combobox'));
		await userEvent.click(getByRole('option', { name: /Alice Smith/ }));
		await waitFor(() => expect(queryByRole('listbox')).not.toBeInTheDocument());

		await rerender({ selectedUser: 'u1' });
		expect(getByRole('combobox')).toHaveValue('Alice Smith (alice@example.com)');
		expect(queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('should show the name and the email of the selected user', async () => {
		const { getByRole } = renderComponent({
			props: { users: sampleUsers, modelValue: 'u1' },
		});

		await waitFor(() =>
			expect(getByRole('combobox')).toHaveValue('Alice Smith (alice@example.com)'),
		);
	});

	it('should show only the name of the selected user when hideEmailInLabel is set', async () => {
		const { getByRole } = renderComponent({
			props: { users: sampleUsers, modelValue: 'u1', hideEmailInLabel: true },
		});

		await waitFor(() => expect(getByRole('combobox')).toHaveValue('Alice Smith'));
	});

	it('should show the email of a selected user without a name when hideEmailInLabel is set', async () => {
		const { getByRole } = renderComponent({
			props: { users: sampleUsers, modelValue: 'u5', hideEmailInLabel: true },
		});

		await waitFor(() => expect(getByRole('combobox')).toHaveValue('eve@example.com'));
	});

	it('should show the avatar of the selected user when showAvatar is set', async () => {
		const { getByTestId, queryByTestId, rerender } = renderComponent({
			props: { users: sampleUsers, showAvatar: true },
		});

		expect(queryByTestId('user-select-avatar')).not.toBeInTheDocument();
		await rerender({ modelValue: 'u1' });
		await waitFor(() => expect(getByTestId('user-select-avatar')).toHaveTextContent('AS'));
	});

	it('should take the avatar initials from the full name when the user has no first or last name', async () => {
		const { getByTestId } = renderComponent({
			props: {
				users: [{ id: 'u9', email: 'nina@example.com', fullName: 'Nina Park' }],
				modelValue: 'u9',
				showAvatar: true,
			},
		});

		await waitFor(() => expect(getByTestId('user-select-avatar')).toHaveTextContent('NP'));
	});

	it('should not show an avatar by default', () => {
		const { queryByTestId } = renderComponent({
			props: { users: sampleUsers, modelValue: 'u1' },
		});

		expect(queryByTestId('user-select-avatar')).not.toBeInTheDocument();
	});

	it('should mark the select as borderless when borderless is set', () => {
		const { getByTestId } = renderComponent({
			props: { users: sampleUsers, borderless: true },
		});

		expect(getByTestId('user-select-trigger')).toHaveClass('borderless');
	});

	it('keeps the selected user name after a search with no match', async () => {
		const { getByRole } = renderComponent({
			props: { users: sampleUsers, modelValue: 'u1' },
		});
		const input = getByRole('combobox');
		await waitFor(() => expect(input).toHaveValue('Alice Smith (alice@example.com)'));

		await userEvent.click(input);
		await fireEvent.update(input, 'zzz');
		expect(screen.queryByRole('option', { name: /Alice Smith/ })).not.toBeInTheDocument();
		await userEvent.click(document.body);

		await waitFor(() => expect(input).toHaveValue('Alice Smith (alice@example.com)'));
	});

	it('shows the loading spinner only while that picker is open', async () => {
		const pickers = defineComponent({
			components: { N8nUserSelect },
			setup() {
				return { users: sampleUsers };
			},
			template: `
				<div>
					<N8nUserSelect data-test-id="first-picker" :users="users" loading />
					<N8nUserSelect data-test-id="second-picker" :users="users" loading />
				</div>
			`,
		});
		const { getByTestId } = createComponentRenderer(pickers)({});
		const first = getByTestId('first-picker');
		const second = getByTestId('second-picker');

		expect(within(first).queryByRole('status', { name: 'Searching' })).not.toBeInTheDocument();
		expect(within(second).queryByRole('status', { name: 'Searching' })).not.toBeInTheDocument();

		await userEvent.click(within(first).getByRole('combobox'));

		expect(within(first).getByRole('status', { name: 'Searching' })).toBeVisible();
		expect(within(second).queryByRole('status', { name: 'Searching' })).not.toBeInTheDocument();
	});

	it('puts a caller class on the picker root', () => {
		const { container, getByTestId } = renderComponent({
			props: { users: sampleUsers },
			attrs: { class: 'userSelect' },
		});

		const root = container.firstElementChild;
		expect(root).toHaveClass('userSelect');
		expect(root).toContainElement(getByTestId('user-select-trigger'));
	});
});
