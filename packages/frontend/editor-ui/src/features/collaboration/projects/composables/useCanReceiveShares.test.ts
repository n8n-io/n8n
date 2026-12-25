import { defineComponent, h } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { render } from '@testing-library/vue';
import { mockedStore } from '@/__tests__/utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import type { IUser } from '@n8n/rest-api-client/api/users';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useCanReceiveShares } from './useCanReceiveShares';

const user = (id: string, isPendingUser = false) => ({ id, isPendingUser }) as IUser;

function setup({
	teamProjects = false,
	folders = false,
	users = [] as IUser[],
}: {
	teamProjects?: boolean;
	folders?: boolean;
	users?: IUser[];
}) {
	const pinia = createTestingPinia();
	setActivePinia(pinia);
	const projectsStore = mockedStore(useProjectsStore);
	const settingsStore = mockedStore(useSettingsStore);
	const usersStore = mockedStore(useUsersStore);
	projectsStore.isTeamProjectFeatureEnabled = teamProjects;
	settingsStore.isFoldersFeatureEnabled = folders;
	usersStore.allUsers = users;
	usersStore.fetchUsers.mockResolvedValue([]);

	let result!: ReturnType<typeof useCanReceiveShares>;
	render(
		defineComponent({
			setup() {
				result = useCanReceiveShares();
				return () => h('div');
			},
		}),
		{ global: { plugins: [pinia] } },
	);
	return { result, usersStore };
}

describe('useCanReceiveShares', () => {
	it('is true without team projects when folders are on and there is another user', () => {
		const { result } = setup({ folders: true, users: [user('1'), user('2')] });
		expect(result.canReceiveShares.value).toBe(true);
	});

	it('is false when the plan has no team projects and no folders', () => {
		const { result } = setup({ users: [user('1'), user('2')] });
		expect(result.canReceiveShares.value).toBe(false);
	});

	it('does not count pending users', () => {
		const { result } = setup({ teamProjects: true, users: [user('1'), user('2', true)] });
		expect(result.canReceiveShares.value).toBe(false);
	});

	it('fetches two verified users when it does not know of another user', () => {
		const { usersStore } = setup({ teamProjects: true, users: [user('1')] });
		expect(usersStore.fetchUsers).toHaveBeenCalledWith({ filter: { isPending: false }, take: 2 });
	});

	it('does not fetch users when it already knows of another user', () => {
		const { usersStore } = setup({ teamProjects: true, users: [user('1'), user('2')] });
		expect(usersStore.fetchUsers).not.toHaveBeenCalled();
	});
});
