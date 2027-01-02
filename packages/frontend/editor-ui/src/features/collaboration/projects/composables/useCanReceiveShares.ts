import { computed, onBeforeMount } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';

/**
 * Tells if other users can share resources with the current user, so the "Shared with me"
 * scope is useful. The rule is the same as the earlier sidebar's "Shared with you" item: the
 * plan has team projects or folders, and the instance has more than one verified user. A user
 * can get a direct share without a team project.
 */
export function useCanReceiveShares() {
	const settingsStore = useSettingsStore();
	const usersStore = useUsersStore();
	const projectsStore = useProjectsStore();

	const hasMultipleVerifiedUsers = computed(
		() => usersStore.allUsers.filter((user) => !user.isPendingUser).length > 1,
	);

	const canReceiveShares = computed(
		() =>
			(projectsStore.isTeamProjectFeatureEnabled || settingsStore.isFoldersFeatureEnabled) &&
			hasMultipleVerifiedUsers.value,
	);

	onBeforeMount(async () => {
		if (hasMultipleVerifiedUsers.value) return;
		try {
			// Two users are sufficient to know if there is another user.
			await usersStore.fetchUsers({ filter: { isPending: false }, take: 2 });
		} catch {
			// Non-fatal: the scope menu stays hidden.
		}
	});

	return { canReceiveShares };
}
