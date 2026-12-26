import { createTestingPinia } from '@pinia/testing';
import { mockedStore } from '@/__tests__/utils';
import { createComponentRenderer } from '@/__tests__/render';
import { getDropdownItems } from '@/__tests__/utils';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/vue';
import { setActivePinia } from 'pinia';
import { defineComponent, ref } from 'vue';
import type { SlotProjectSelection } from '@n8n/frontend-module-sdk';

import { createProjectListItem, createTestProject } from '../__tests__/utils';
import { useProjectsStore } from '../projects.store';
import ProjectFilter from './ProjectFilter.vue';

const renderComponent = createComponentRenderer(ProjectFilter);

let projectsStore: ReturnType<typeof mockedStore<typeof useProjectsStore>>;

const teamProjects = Array.from({ length: 2 }, () => createProjectListItem('team'));
// A personal project's name is the owner's name and address, or only the address of a pending user.
const personalProject = {
	...createProjectListItem('personal'),
	name: 'Owner Name <owner@example.com>',
};
const pendingPersonalProject = {
	...createProjectListItem('personal'),
	name: '<pending@example.com>',
};
const projects = [personalProject, pendingPersonalProject, ...teamProjects];

describe('ProjectFilter', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());

		projectsStore = mockedStore(useProjectsStore);
		projectsStore.myProjects = projects;
		projectsStore.availableProjects = projects;
		projectsStore.getAvailableProjects.mockResolvedValue();
		projectsStore.searchProjects.mockResolvedValue({ count: projects.length, data: projects });
		projectsStore.globalProjectPermissions = { list: true };
	});

	it('emits the selected project id', async () => {
		const { emitted, getByTestId } = renderComponent({ props: { modelValue: null } });

		const select = getByTestId('project-sharing-select');
		await userEvent.click(select);

		const items = await getDropdownItems(select);
		const match = [...items].find(
			(item) => item.querySelector('p')?.textContent?.trim() === teamProjects[0].name,
		);
		expect(match).toBeDefined();
		await userEvent.click(match as Element);

		await waitFor(() => {
			expect(emitted('update:modelValue')).toEqual([[{ id: teamProjects[0].id }]]);
		});
	});

	it('lists team projects first, then personal projects, and hides the projects of pending users', async () => {
		const { getByTestId } = renderComponent({ props: { modelValue: null } });

		const select = getByTestId('project-sharing-select');
		await userEvent.click(select);

		const items = await getDropdownItems(select);
		const texts = [...items].map((item) => item.textContent?.trim() ?? '');
		const teamNames = teamProjects.map((project) => project.name ?? '').sort();
		expect(texts).toHaveLength(teamNames.length + 1);
		teamNames.forEach((name, index) => expect(texts[index]).toContain(name));
		expect(texts[teamNames.length]).toContain('Owner Name');
	});

	it('preloads projects only when the caller cannot list them remotely', async () => {
		projectsStore.globalProjectPermissions = { list: false };

		renderComponent({ props: { modelValue: null } });

		await waitFor(() => {
			expect(projectsStore.getAvailableProjects).toHaveBeenCalled();
		});
	});

	it('does not preload projects when remote search is available', async () => {
		renderComponent({ props: { modelValue: null } });

		await waitFor(() => {
			expect(projectsStore.getAvailableProjects).not.toHaveBeenCalled();
		});
	});

	// Reported by filter: mounting with a non-null model showed an empty picker while
	// the caller displayed filtered data. A consumer that restores its filter from the
	// URL hits this on first paint.
	it('shows the project a caller arrives with', async () => {
		const { getByTestId } = renderComponent({
			props: { modelValue: { id: teamProjects[0].id } },
		});

		const input = () =>
			getByTestId('project-sharing-select').querySelector('input') as HTMLInputElement;
		await waitFor(() => expect(input().value).toBe(teamProjects[0].name));
	});

	it('does not echo an arriving selection back at the caller', async () => {
		const { emitted } = renderComponent({
			props: { modelValue: { id: teamProjects[0].id } },
		});

		await waitFor(() => expect(projectsStore.getAvailableProjects).not.toHaveBeenCalled());
		expect(emitted('update:modelValue')).toBeUndefined();
	});

	it('resolves an arriving selection that only the member preload can see', async () => {
		// Nothing is seeded up front, so the `immediate` watcher finds no project at
		// setup and only the preload can supply it. Seeding it beforehand made this
		// test pass with the post-preload resolve deleted.
		projectsStore.globalProjectPermissions = { list: false };
		projectsStore.myProjects = [];
		projectsStore.availableProjects = [];
		projectsStore.getAvailableProjects.mockImplementation(async () => {
			projectsStore.myProjects = teamProjects;
		});

		const { getByTestId } = renderComponent({
			props: { modelValue: { id: teamProjects[1].id } },
		});

		const input = () =>
			getByTestId('project-sharing-select').querySelector('input') as HTMLInputElement;
		await waitFor(() => expect(input().value).toBe(teamProjects[1].name));
	});

	it('clears the shown selection when the caller resets the model to null', async () => {
		// Driven through a real `v-model` parent, because the clear path is what the
		// caller writes back: the insights dashboard nulls its ref after a forbidden
		// project response.
		const selected = ref<SlotProjectSelection>(null);
		const Host = defineComponent({
			components: { ProjectFilter },
			setup: () => ({ selected }),
			template: '<ProjectFilter v-model="selected" />',
		});

		const { getByTestId } = createComponentRenderer(Host)();

		const select = getByTestId('project-sharing-select');
		await userEvent.click(select);
		const items = await getDropdownItems(select);
		const match = [...items].find(
			(item) => item.querySelector('p')?.textContent?.trim() === teamProjects[0].name,
		);
		await userEvent.click(match as Element);

		await waitFor(() => expect(selected.value).toEqual({ id: teamProjects[0].id }));

		const input = () =>
			getByTestId('project-sharing-select').querySelector('input') as HTMLInputElement;
		await waitFor(() => expect(input().value).toBe(teamProjects[0].name));

		selected.value = null;

		await waitFor(() => expect(input().value).toBe(''));
	});

	it('shows Personal instead of the user’s name and email for their own personal project', async () => {
		const ownPersonal = {
			...createProjectListItem('personal'),
			name: 'Ada Lovelace <ada@example.com>',
			icon: null,
		};
		const peerPersonal = {
			...createProjectListItem('personal'),
			name: 'Grace Hopper <grace@example.com>',
			icon: null,
		};
		const allProjects = [ownPersonal, peerPersonal, ...teamProjects];
		projectsStore.personalProject = createTestProject({
			id: ownPersonal.id,
			name: ownPersonal.name,
			type: 'personal',
			icon: null,
		});
		projectsStore.myProjects = [ownPersonal, ...teamProjects];
		projectsStore.availableProjects = allProjects;
		projectsStore.searchProjects.mockResolvedValue({
			count: allProjects.length,
			data: allProjects,
		});

		const { getByTestId } = renderComponent({
			props: { modelValue: { id: ownPersonal.id } },
		});

		const select = getByTestId('project-sharing-select');
		const input = () => select.querySelector('input') as HTMLInputElement;
		await waitFor(() => expect(input().value).toBe('Personal'));

		await userEvent.click(select);
		const items = await getDropdownItems(select);
		const labels = [...items].map((item) => ({
			name: item.querySelector('p')?.textContent?.trim(),
			email: item.querySelector('small')?.textContent?.trim(),
		}));

		expect(labels).toContainEqual({ name: 'Personal', email: '' });
		expect(labels).toContainEqual({ name: 'Grace Hopper', email: 'grace@example.com' });
		expect(labels.some((label) => label.email === 'ada@example.com')).toBe(false);
	});

	it('keeps the current user’s unnamed personal project selectable and searchable as Personal', async () => {
		const ownPersonal = {
			...createProjectListItem('personal'),
			name: '<ada@example.com>',
			icon: null,
		};
		const marketing = { ...createProjectListItem('team'), name: 'Marketing' };
		projectsStore.globalProjectPermissions = { list: false };
		projectsStore.personalProject = createTestProject({
			id: ownPersonal.id,
			name: ownPersonal.name,
			type: 'personal',
			icon: null,
		});
		projectsStore.myProjects = [ownPersonal, marketing];
		projectsStore.availableProjects = projectsStore.myProjects;

		const { emitted, getByTestId } = renderComponent({
			props: { modelValue: null },
		});

		const select = getByTestId('project-sharing-select');
		const combobox = select.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await userEvent.type(combobox, 'Pers');

		await waitFor(() => {
			const names = screen
				.getAllByTestId('project-sharing-info')
				.map((item) => item.querySelector('p')?.textContent?.trim());
			expect(names).toEqual(['Personal']);
		});

		await userEvent.click(screen.getByTestId('project-sharing-info'));

		await waitFor(() => {
			expect(emitted('update:modelValue')).toEqual([[{ id: ownPersonal.id }]]);
			expect(combobox.value).toBe('Personal');
		});
	});

	it('includes Personal in the initial dropdown when paginated results omit it without inflating the remaining count', async () => {
		const ownPersonal = {
			...createProjectListItem('personal'),
			name: 'Ada Lovelace <ada@example.com>',
			icon: null,
		};
		projectsStore.personalProject = createTestProject({
			id: ownPersonal.id,
			name: ownPersonal.name,
			type: 'personal',
			icon: null,
		});
		projectsStore.myProjects = [];
		projectsStore.availableProjects = teamProjects;
		// Two off-page projects: the user's own personal project plus one other project.
		projectsStore.searchProjects.mockResolvedValue({
			count: teamProjects.length + 2,
			data: teamProjects,
		});

		const { emitted, getByTestId } = renderComponent({
			props: { modelValue: null },
		});

		const select = getByTestId('project-sharing-select');
		await userEvent.click(select);

		const items = await getDropdownItems(select);
		const labels = [...items].map((item) => item.querySelector('p')?.textContent?.trim());
		expect(labels).toContain('Personal');
		expect(screen.getByText('1 more results — refine your search')).toBeInTheDocument();

		const personalOption = [...items].find(
			(item) => item.querySelector('p')?.textContent?.trim() === 'Personal',
		);
		await userEvent.click(personalOption as Element);

		await waitFor(() => {
			expect(emitted('update:modelValue')).toEqual([[{ id: ownPersonal.id }]]);
		});
	});

	it.each([
		{
			caseName: 'does not match the raw personal project name',
			rawName: 'Ada Lovelace <ada@example.com>',
			expectedNotice: '2 more results — refine your search',
		},
		{
			caseName: 'already matches the raw personal project name',
			rawName: 'Perseus <perseus@example.com>',
			expectedNotice: '1 more results — refine your search',
		},
	])(
		'shows the right remaining count when a paginated search $caseName',
		async ({ rawName, expectedNotice }) => {
			const ownPersonal = {
				...createProjectListItem('personal'),
				name: rawName,
				icon: null,
			};
			projectsStore.personalProject = createTestProject({
				id: ownPersonal.id,
				name: ownPersonal.name,
				type: 'personal',
				icon: null,
			});
			projectsStore.myProjects = [ownPersonal, ...teamProjects];
			projectsStore.availableProjects = teamProjects;
			projectsStore.searchProjects.mockResolvedValue({
				count: teamProjects.length + 2,
				data: teamProjects,
			});

			const { getByTestId } = renderComponent({
				props: { modelValue: null },
			});

			const select = getByTestId('project-sharing-select');
			const combobox = select.querySelector<HTMLInputElement>('input[role="combobox"]')!;
			await userEvent.type(combobox, 'Pers');

			await waitFor(() => {
				expect(screen.getByText('Personal')).toBeInTheDocument();
				expect(screen.getByText(expectedNotice)).toBeInTheDocument();
			});
		},
	);
});
