import { waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import { clickDropdownItem, getDropdownItems } from '@/__tests__/utils';
import { createProjectListItem, createProjectSharingData } from '../__tests__/utils';
import ProjectSharing from './ProjectSharing.vue';
import type { AllRolesMap } from '@n8n/permissions';
import { i18n, useI18n } from '@n8n/i18n';
import type * as I18nModule from '@n8n/i18n';
import type { ProjectListItem } from '../projects.types';
import type { ProjectSearchFn } from '../projects.utils';
import { DEBOUNCE_TIME } from '@/app/constants';
import { getDebounceTime } from '@n8n/composables/useDebounce';

vi.mock('@n8n/i18n', async (importOriginal) => {
	const actual = await importOriginal<typeof I18nModule>();
	return {
		...actual,
		useI18n: vi.fn(),
	};
});

const { confirmMock } = vi.hoisted(() => ({
	confirmMock: vi.fn(),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: confirmMock }),
}));

const mockBaseText = vi.fn((key: string) => {
	const translations: Record<string, string> = {
		'projects.sharing.allUsers': 'All users and projects',
		'auth.roles.owner': 'Owner',
		'projects.sharing.removeAccess': 'Remove access',
	};
	return translations[key] || key;
});

/** Creates a searchFn that filters a static list locally, matching the strategy pattern. */
const createTestSearchFn = (projects: ProjectListItem[]): ProjectSearchFn => {
	return async (query: string) => {
		const lowerQuery = query.toLowerCase();
		const filtered = projects.filter(
			(p) => !query || (p.name?.toLowerCase().includes(lowerQuery) ?? false),
		);
		return { count: filtered.length, data: filtered };
	};
};

/** Creates a searchFn that returns more results than displayed (for "more results" tests). */
const createTestSearchFnWithCount = (
	projects: ProjectListItem[],
	totalCount: number,
): ProjectSearchFn => {
	return async (query: string) => {
		const lowerQuery = query.toLowerCase();
		const filtered = projects.filter(
			(p) => !query || (p.name?.toLowerCase().includes(lowerQuery) ?? false),
		);
		return { count: totalCount, data: filtered };
	};
};

const renderComponent = createComponentRenderer(ProjectSharing);

/** The checked row in a Reka menu. ProjectSharingInfo puts the name in a `p`. */
const selectedOptionName = (items: NodeListOf<Element>) => {
	const selectedItem = Array.from(items).find(
		(item) => item.getAttribute('data-state') === 'checked',
	);
	expect(selectedItem).toBeTruthy();
	return selectedItem?.querySelector('p')?.textContent?.trim();
};

/**
 * Open the project combobox from its chevron. A click on the input can land on
 * the first option in jsdom and close the menu.
 */
const openProjectMenu = async (root: HTMLElement) => {
	// Focus after an add opens the menu. A second click on the chevron closes it.
	let listbox = document.querySelector('[role="listbox"][data-state="open"]');
	if (!(listbox instanceof HTMLElement)) {
		const trigger = root.querySelector('button[tabindex="-1"]');
		expect(trigger).toBeInstanceOf(HTMLElement);
		if (!(trigger instanceof HTMLElement)) return document.querySelectorAll('[role="option"]');
		await clickDropdownItem(trigger);
		listbox = await waitFor(() => {
			const node = document.querySelector('[role="listbox"][data-state="open"]');
			expect(node).toBeInstanceOf(HTMLElement);
			return node;
		});
	}
	if (!(listbox instanceof HTMLElement)) return document.querySelectorAll('[role="option"]');
	listbox.style.pointerEvents = 'auto';
	return listbox.querySelectorAll('[role="option"]');
};

const personalProjects = Array.from({ length: 3 }, createProjectListItem);
const teamProjects = Array.from({ length: 3 }, () => createProjectListItem('team'));
const homeProject = createProjectSharingData();

describe('ProjectSharing', () => {
	beforeEach(() => {
		vi.mocked(useI18n).mockReturnValue({
			baseText: mockBaseText,
		} as unknown as ReturnType<typeof useI18n>);
	});

	it('should render empty select when no projects returned and no selected project existing', async () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				searchFn: createTestSearchFn([]),
				modelValue: [],
			},
		});

		expect(getByTestId('project-sharing-select')).toBeInTheDocument();
		expect(queryByTestId('project-sharing-list-item')).not.toBeInTheDocument();
		expect(queryByTestId('project-sharing-owner')).not.toBeInTheDocument();
	});

	it('should show the dropdown chevron', () => {
		const { getByTestId } = renderComponent({
			props: {
				searchFn: createTestSearchFn([]),
				modelValue: null,
			},
		});

		expect(
			getByTestId('project-sharing-select').querySelector('[data-icon="chevron-down"]'),
		).toBeInTheDocument();
	});

	it('shows one leading visual on each project option', async () => {
		const { getByTestId } = renderComponent({
			props: {
				searchFn: createTestSearchFn(personalProjects),
				modelValue: [],
			},
		});

		const dropdownItems = await getDropdownItems(getByTestId('project-sharing-select'));

		expect(dropdownItems[0].querySelector('[data-icon="user"]')).toBeNull();
		expect(dropdownItems[0].querySelector('[data-test-id="project-sharing-info"]')).not.toBeNull();
	});

	it('keeps the menu inside the field when teleported is false', async () => {
		const { container, getByTestId } = renderComponent({
			props: {
				searchFn: createTestSearchFn(personalProjects),
				modelValue: [],
				teleported: false,
			},
		});

		await openProjectMenu(getByTestId('project-sharing-select'));

		await waitFor(() => {
			const listbox = container.querySelector('[role="listbox"][data-state="open"]');
			expect(listbox).toBeInstanceOf(HTMLElement);
		});
	});

	it('should filter, add and remove projects', async () => {
		const { getByTestId, getAllByTestId, queryAllByTestId, emitted } = renderComponent({
			props: {
				searchFn: createTestSearchFn(personalProjects),
				modelValue: [personalProjects[0]],
				roles: [
					{
						slug: 'project:admin',
						displayName: 'Admin',
						role: 'project:admin',
						name: 'Admin',
					},
					{
						slug: 'project:editor',
						displayName: 'Editor',
						role: 'project:editor',
						name: 'Editor',
					},
				] as unknown as AllRolesMap['workflow' | 'credential' | 'project'],
			},
		});

		// Check the initial state (one selected project comes from the modelValue prop)
		expect(getAllByTestId('project-sharing-list-item')).toHaveLength(1);
		expect(getByTestId('project-sharing-role-select')).toHaveTextContent('Admin');

		const projectLookup = () => getByTestId('project-sharing-select');

		// Get the dropdown items (personalProjects[0] is excluded because it's already selected)
		let projectSelectDropdownItems = await openProjectMenu(projectLookup());
		expect(projectSelectDropdownItems).toHaveLength(2);

		// Add a project (first from the dropdown list)
		await userEvent.click(projectSelectDropdownItems[0]);
		expect(emitted()['update:modelValue']).toEqual([[[expect.any(Object), expect.any(Object)]]]);

		expect(getAllByTestId('project-sharing-list-item')).toHaveLength(2);
		await waitFor(() => {
			expect(projectLookup().querySelector('input')).toHaveValue('');
		});
		expect(projectLookup().querySelector('input')).toHaveFocus();
		projectSelectDropdownItems = await openProjectMenu(projectLookup());
		expect(projectSelectDropdownItems).toHaveLength(1);

		let actionDropDownItems = await getDropdownItems(
			getAllByTestId('project-sharing-list-item')[0],
		);
		expect(actionDropDownItems).toHaveLength(2);

		// Click on the remove button
		await userEvent.click(
			within(getAllByTestId('project-sharing-list-item')[0]).getByTestId('project-sharing-remove'),
		);
		expect(emitted()['update:modelValue']).toEqual([
			[[expect.any(Object), expect.any(Object)]],
			[[expect.any(Object)]],
		]);

		// Check the state
		expect(getAllByTestId('project-sharing-list-item')).toHaveLength(1);
		projectSelectDropdownItems = await openProjectMenu(projectLookup());
		expect(projectSelectDropdownItems).toHaveLength(2);

		actionDropDownItems = await getDropdownItems(getAllByTestId('project-sharing-list-item')[0]);
		expect(actionDropDownItems).toHaveLength(2);

		// Remove the last selected project
		await userEvent.click(
			within(getAllByTestId('project-sharing-list-item')[0]).getByTestId('project-sharing-remove'),
		);
		expect(emitted()['update:modelValue']).toEqual([
			[[expect.any(Object), expect.any(Object)]],
			[[expect.any(Object)]],
			[[]],
		]);

		// Check the final state
		expect(queryAllByTestId('project-sharing-list-item')).toHaveLength(0);
		projectSelectDropdownItems = await openProjectMenu(projectLookup());
		expect(projectSelectDropdownItems).toHaveLength(3);
	});

	it('should label the remove button "Remove access"', async () => {
		const { getByTestId, findByText } = renderComponent({
			props: {
				searchFn: createTestSearchFn(personalProjects),
				modelValue: [personalProjects[0]],
			},
		});

		const removeButton = getByTestId('project-sharing-remove');
		expect(removeButton).toHaveAttribute('aria-label', 'Remove access');

		await userEvent.hover(removeButton);
		expect(await findByText('Remove access')).toBeVisible();
	});

	it('should work as a simple select when model is not an array', async () => {
		const { getByTestId, queryByTestId, emitted } = renderComponent({
			props: {
				searchFn: createTestSearchFn(teamProjects),
				modelValue: null,
			},
		});

		expect(queryByTestId('project-sharing-owner')).not.toBeInTheDocument();

		const projectSelect = getByTestId('project-sharing-select');

		// Get the dropdown items
		let projectSelectDropdownItems = await openProjectMenu(projectSelect);
		expect(projectSelectDropdownItems).toHaveLength(3);

		// Select the first project from the dropdown list
		await userEvent.click(projectSelectDropdownItems[0]);
		expect(queryByTestId('project-sharing-list-item')).not.toBeInTheDocument();
		projectSelectDropdownItems = await openProjectMenu(projectSelect);
		expect(projectSelectDropdownItems).toHaveLength(3);

		const selectedValue = selectedOptionName(projectSelectDropdownItems);
		expect(selectedValue).toBeTruthy();
		expect(emitted()['update:modelValue']).toEqual([
			[
				expect.objectContaining({
					name: selectedValue,
				}),
			],
		]);

		// Select another project from the dropdown list
		await userEvent.click(projectSelectDropdownItems[1]);
		projectSelectDropdownItems = await openProjectMenu(projectSelect);
		expect(projectSelectDropdownItems).toHaveLength(3);
		const newSelectedValue = selectedOptionName(projectSelectDropdownItems);
		expect(newSelectedValue).toBeTruthy();
		expect(emitted()['update:modelValue']).toEqual([
			expect.any(Array),
			[
				expect.objectContaining({
					name: newSelectedValue,
				}),
			],
		]);
	});

	it('should show a selected project that is not in the returned search page', async () => {
		const selected = createProjectSharingData('team');
		const { getByTestId } = renderComponent({
			props: {
				// The count includes the selected project, which is not on the returned page.
				searchFn: createTestSearchFnWithCount(teamProjects, teamProjects.length + 1),
				modelValue: selected,
			},
		});

		const projectSelect = getByTestId('project-sharing-select');
		await waitFor(() =>
			expect(within(projectSelect).getByRole('combobox')).toHaveValue(selected.name),
		);

		const items = await getDropdownItems(projectSelect);
		expect(items).toHaveLength(teamProjects.length + 1);
		expect(selectedOptionName(items)).toBe(selected.name);
	});

	it('keeps the selected project name when the search excludes it', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		try {
			const selected = { ...createProjectListItem('team'), name: 'Archive' };
			const searchFn = vi.fn(async (query: string) => {
				if (query && query !== selected.name) return { count: 0, data: [] };
				return { count: 1, data: [selected] };
			});
			const { getByTestId } = renderComponent({
				props: {
					searchFn,
					modelValue: selected,
				},
			});

			const projectSelect = getByTestId('project-sharing-select');
			const input = within(projectSelect).getByRole('combobox');
			await waitFor(() => expect(input).toHaveValue(selected.name));

			await user.type(input, 'zzz');
			await vi.advanceTimersByTimeAsync(getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
			expect(searchFn).toHaveBeenCalledWith('zzz');

			await user.keyboard('{Escape}');
			await waitFor(() => expect(input).toHaveValue(selected.name));
			await vi.advanceTimersByTimeAsync(getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
			expect(searchFn.mock.calls.map((call) => call[0])).not.toContain(selected.id);
		} finally {
			vi.useRealTimers();
		}
	});

	it('should render home project as owner when defined', async () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				searchFn: createTestSearchFn(personalProjects),
				modelValue: [],
				homeProject,
			},
		});

		expect(getByTestId('project-sharing-select')).toBeInTheDocument();
		expect(queryByTestId('project-sharing-list-item')).not.toBeInTheDocument();
		expect(getByTestId('project-sharing-owner')).toBeInTheDocument();
	});

	it('should show "more results" indicator when server has more results than displayed', async () => {
		const { getByTestId } = renderComponent({
			props: {
				searchFn: createTestSearchFnWithCount(personalProjects, 200),
				modelValue: [],
			},
		});

		const projectSelect = getByTestId('project-sharing-select');
		const dropdownItems = await getDropdownItems(projectSelect);

		// Last item should be the disabled "more results" indicator
		const lastItem = dropdownItems[dropdownItems.length - 1];
		expect(lastItem).toHaveAttribute('data-disabled');
		expect(lastItem).toHaveTextContent('projects.sharing.moreResults');
	});

	it('shows the total count and a search hint without a divider when no initial projects are available (LIGO-1092)', async () => {
		vi.mocked(useI18n).mockReturnValue(i18n);
		// LIGO-1092: The initial page has projects, but the filter hides all of them.
		const firstPage = Array.from({ length: 50 }, () => createProjectListItem('team'));
		const searchFn = vi.fn(createTestSearchFnWithCount(firstPage, 511));
		const { getByTestId } = renderComponent({
			props: {
				searchFn,
				filterFn: () => false,
				modelValue: [],
			},
		});

		const dropdownItems = await getDropdownItems(getByTestId('project-sharing-select'));
		expect(searchFn).toHaveBeenCalledWith('');
		expect(dropdownItems).toHaveLength(1);
		expect(dropdownItems[0]).toHaveTextContent('511 results - Start typing to search');
		expect(dropdownItems[0].className).not.toMatch(/moreResults/);
	});

	it('should not show "more results" indicator when all results fit', async () => {
		const { getByTestId } = renderComponent({
			props: {
				searchFn: createTestSearchFn(personalProjects),
				modelValue: [],
			},
		});

		const projectSelect = getByTestId('project-sharing-select');
		const dropdownItems = await getDropdownItems(projectSelect);

		expect(dropdownItems).toHaveLength(personalProjects.length);
		// No disabled items
		const disabledItems = Array.from(dropdownItems).filter((item) =>
			item.hasAttribute('data-disabled'),
		);
		expect(disabledItems).toHaveLength(0);
	});

	describe('ordering', () => {
		const unorderedProjects: ProjectListItem[] = [
			{ ...createProjectListItem('team'), name: 'Charlie' },
			{ ...createProjectListItem('team'), name: 'Alpha' },
			{ ...createProjectListItem('team'), name: 'Bravo' },
		];

		it('should list projects alphabetically by name regardless of input order', async () => {
			const { getByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(unorderedProjects),
					modelValue: [],
				},
			});

			const projectSelect = getByTestId('project-sharing-select');
			const dropdownItems = await getDropdownItems(projectSelect);
			const names = Array.from(dropdownItems).map((item) => item.textContent?.trim());

			expect(names).toEqual(['Alpha', 'Bravo', 'Charlie']);
		});

		it('should keep "All Users" first and sort the remaining projects alphabetically', async () => {
			const { getByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(unorderedProjects),
					modelValue: [],
					canShareGlobally: true,
				},
			});

			const projectSelect = getByTestId('project-sharing-select');
			const dropdownItems = await getDropdownItems(projectSelect);
			const names = Array.from(dropdownItems).map((item) => item.textContent?.trim());

			expect(names).toEqual(['All users and projects', 'Alpha', 'Bravo', 'Charlie']);
		});
	});

	describe('global sharing', () => {
		it('should show "All Users" option when canShareGlobally is true', async () => {
			const { getByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [],
					canShareGlobally: true,
				},
			});

			const projectSelect = getByTestId('project-sharing-select');
			const dropdownItems = await getDropdownItems(projectSelect);

			// "All users and projects" should be the first option
			expect(dropdownItems[0]).toHaveTextContent('All users and projects');
			// Total items should be projects + "All Users"
			expect(dropdownItems).toHaveLength(personalProjects.length + 1);
		});

		it('should not show "All Users" option when canShareGlobally is false', async () => {
			const { getByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [],
					canShareGlobally: false,
				},
			});

			const projectSelect = getByTestId('project-sharing-select');
			const dropdownItems = await getDropdownItems(projectSelect);

			// "All users and projects" should not be present
			expect(dropdownItems[0]).not.toHaveTextContent('All users and projects');
			expect(dropdownItems).toHaveLength(personalProjects.length);
		});

		it('should not show "All Users" option when canShareGlobally is undefined', async () => {
			const { getByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [],
				},
			});

			const projectSelect = getByTestId('project-sharing-select');
			const dropdownItems = await getDropdownItems(projectSelect);

			// "All users and projects" should not be present
			expect(dropdownItems[0]).not.toHaveTextContent('All users and projects');
			expect(dropdownItems).toHaveLength(personalProjects.length);
		});

		it('should emit update:shareWithAllUsers when "All Users" is selected', async () => {
			const { getByTestId, emitted } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [],
					canShareGlobally: true,
				},
			});

			const projectSelect = getByTestId('project-sharing-select');
			const dropdownItems = await getDropdownItems(projectSelect);

			// Select "All Users" (first item)
			await userEvent.click(dropdownItems[0]);

			expect(emitted()['update:shareWithAllUsers']).toBeTruthy();
			expect(emitted()['update:shareWithAllUsers']).toEqual([[true]]);

			await waitFor(() => {
				expect(getByTestId('project-sharing-select').querySelector('input')).toHaveValue('');
			});
		});

		it('should show "All Users" in selected list when isSharedGlobally is true', async () => {
			const { getAllByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [],
					canShareGlobally: true,
					isSharedGlobally: true,
				},
			});

			const listItems = getAllByTestId('project-sharing-list-item');
			// First item should be "All users and projects"
			expect(listItems[0]).toHaveTextContent('All users and projects');
		});

		it('should emit update:shareWithAllUsers with false when "All Users" is removed', async () => {
			const { getAllByTestId, emitted } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [],
					canShareGlobally: true,
					isSharedGlobally: true,
					roles: [
						{
							role: 'project:admin',
							name: 'Admin',
						},
					] as unknown as AllRolesMap['workflow' | 'credential' | 'project'],
				},
			});

			const listItems = getAllByTestId('project-sharing-list-item');
			const removeButton = within(listItems[0]).getByTestId('project-sharing-remove');

			await userEvent.click(removeButton);

			expect(emitted()['update:shareWithAllUsers']).toBeTruthy();
			expect(emitted()['update:shareWithAllUsers']).toEqual([[false]]);
		});

		it('should not show remove button for "All Users" when canShareGlobally is false', async () => {
			const { getAllByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [],
					canShareGlobally: false,
					isSharedGlobally: true,
				},
			});

			const listItems = getAllByTestId('project-sharing-list-item');
			const removeButton = within(listItems[0]).queryByTestId('project-sharing-remove');

			// Remove button should not exist for "All Users" when canShareGlobally is false
			expect(removeButton).not.toBeInTheDocument();
		});

		it('should not show "All Users" in dropdown when already globally shared', async () => {
			const { getByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [],
					canShareGlobally: true,
					isSharedGlobally: true,
				},
			});

			const projectSelect = getByTestId('project-sharing-select');
			const dropdownItems = await getDropdownItems(projectSelect);

			// "All users and projects" should not be in dropdown when already shared globally
			expect(dropdownItems[0]).not.toHaveTextContent('All users and projects');
			expect(dropdownItems).toHaveLength(personalProjects.length);
		});
	});

	describe('static role badge', () => {
		const roles = [{ slug: 'credential:user', displayName: 'Can use' }] as unknown as AllRolesMap[
			| 'workflow'
			| 'credential'
			| 'project'];

		it('does not show a role badge in static mode by default (other consumers unaffected)', () => {
			const { getAllByTestId, queryByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [personalProjects[0]],
					roles,
					static: true,
				},
			});

			expect(getAllByTestId('project-sharing-list-item')).toHaveLength(1);
			expect(queryByTestId('project-sharing-static-role')).not.toBeInTheDocument();
		});

		it('shows a static role badge when roleDescriptions is supplied', () => {
			const { getByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [personalProjects[0]],
					roles,
					static: true,
					roleDescriptions: { 'credential:user': "Can't edit it" },
				},
			});

			expect(getByTestId('project-sharing-static-role')).toHaveTextContent('Can use');
		});

		it('labels the remove button "Remove access" next to the static role', async () => {
			const { getByTestId, findByText } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [personalProjects[0]],
					roles,
					static: false,
					roleDescriptions: { 'credential:user': "Can't edit it" },
				},
			});

			const removeButton = getByTestId('project-sharing-remove');
			expect(removeButton).toHaveAttribute('aria-label', 'Remove access');

			await userEvent.hover(removeButton);
			expect(await findByText('Remove access')).toBeVisible();
		});

		it('shows the badge (replacing the select) even when not static, since roleDescriptions implies a single fixed role', () => {
			const { getByTestId, queryByTestId } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [personalProjects[0]],
					roles,
					static: false,
					roleDescriptions: { 'credential:user': "Can't edit it" },
				},
			});

			expect(getByTestId('project-sharing-static-role')).toHaveTextContent('Can use');
			expect(queryByTestId('project-sharing-role-select')).not.toBeInTheDocument();
		});
	});

	describe('confirmRemoval', () => {
		const roles = [{ slug: 'credential:user', displayName: 'Can use' }] as unknown as AllRolesMap[
			| 'workflow'
			| 'credential'
			| 'project'];

		beforeEach(() => {
			confirmMock.mockReset();
		});

		it('removes instantly when confirmRemoval is not supplied', async () => {
			const { getAllByTestId, emitted } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [personalProjects[0]],
					roles,
				},
			});

			await userEvent.click(
				within(getAllByTestId('project-sharing-list-item')[0]).getByTestId(
					'project-sharing-remove',
				),
			);

			expect(confirmMock).not.toHaveBeenCalled();
			expect(emitted()['update:modelValue']).toEqual([[[]]]);
			expect(emitted().projectRemoved).toBeTruthy();
		});

		it('asks for confirmation and removes when confirmed', async () => {
			confirmMock.mockResolvedValue('confirm');
			const confirmRemoval = vi.fn(() => ({
				title: 'Remove this project’s access?',
				message: 'Removing it only removes that project’s access.',
			}));

			const { getAllByTestId, emitted } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [personalProjects[0]],
					roles,
					confirmRemoval,
				},
			});

			await userEvent.click(
				within(getAllByTestId('project-sharing-list-item')[0]).getByTestId(
					'project-sharing-remove',
				),
			);

			expect(confirmRemoval).toHaveBeenCalledWith(personalProjects[0]);
			expect(confirmMock).toHaveBeenCalledWith(
				'Removing it only removes that project’s access.',
				'Remove this project’s access?',
				expect.any(Object),
			);
			expect(emitted()['update:modelValue']).toEqual([[[]]]);
		});

		it('does not remove when the confirmation is dismissed', async () => {
			confirmMock.mockResolvedValue('cancel');
			const confirmRemoval = vi.fn(() => ({
				title: 'Remove this project’s access?',
				message: 'Removing it only removes that project’s access.',
			}));

			const { getAllByTestId, emitted } = renderComponent({
				props: {
					searchFn: createTestSearchFn(personalProjects),
					modelValue: [personalProjects[0]],
					roles,
					confirmRemoval,
				},
			});

			await userEvent.click(
				within(getAllByTestId('project-sharing-list-item')[0]).getByTestId(
					'project-sharing-remove',
				),
			);

			expect(confirmMock).toHaveBeenCalled();
			expect(emitted()['update:modelValue']).toBeFalsy();
			expect(emitted().projectRemoved).toBeFalsy();
		});
	});
});
