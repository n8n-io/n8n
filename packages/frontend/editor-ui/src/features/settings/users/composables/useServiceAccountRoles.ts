import { computed } from 'vue';
import { ROLE } from '@n8n/api-types';
import type { SelectItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRolesStore } from '@n8n/stores/roles.store';

/**
 * The roles that a service account can hold: Member or a custom global role.
 * The server decides which custom roles are allowed, and refuses the others.
 */
export function useServiceAccountRoles() {
	const i18n = useI18n();
	const rolesStore = useRolesStore();

	/** Grouped like the role pickers elsewhere: system roles first, then custom roles. */
	const roleOptions = computed((): Array<SelectItem<string>> => {
		const customRoles = rolesStore.customInstanceRoles
			.filter((role) => role.licensed)
			.map((role) => ({ value: role.slug, label: role.displayName }));
		return [
			{
				type: 'group',
				label: i18n.baseText('settings.serviceAccounts.createDialog.role.systemRoles'),
				items: [{ value: ROLE.Member, label: i18n.baseText('auth.roles.member') }],
			},
			...(customRoles.length
				? [
						{
							type: 'group' as const,
							label: i18n.baseText('settings.serviceAccounts.createDialog.role.customRoles'),
							items: customRoles,
						},
					]
				: []),
		];
	});

	function roleLabel(slug: string): string {
		if (slug === ROLE.Member) return i18n.baseText('auth.roles.member');
		return rolesStore.customInstanceRoles.find((role) => role.slug === slug)?.displayName ?? slug;
	}

	/** The description of a global role, from the server. Null when the role has none. */
	function roleDescription(slug: string): string | null {
		return rolesStore.roles.global.find((role) => role.slug === slug)?.description ?? null;
	}

	return { roleOptions, roleLabel, roleDescription };
}
