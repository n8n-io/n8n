import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { useRolesStore } from '@n8n/stores/roles.store';
import { mockedStore } from '@/__tests__/utils';
import { useServiceAccountRoles } from '@/features/settings/users/composables/useServiceAccountRoles';

function customRole(slug: string, displayName: string, licensed = true) {
	return { slug, displayName, licensed, systemRole: false, roleType: 'global', scopes: [] };
}

/** The tests need only the fields of a role that the composable reads. */
const roles = (items: Array<ReturnType<typeof customRole>>) =>
	items as unknown as ReturnType<typeof useRolesStore>['customInstanceRoles'];

describe('useServiceAccountRoles', () => {
	let rolesStore: ReturnType<typeof mockedStore<typeof useRolesStore>>;

	beforeEach(() => {
		setActivePinia(createTestingPinia());
		rolesStore = mockedStore(useRolesStore);
	});

	it('groups Member under system roles and the licensed custom roles under custom roles', () => {
		rolesStore.customInstanceRoles = roles([
			customRole('global:workflow-reader', 'Workflow reader'),
			customRole('global:unlicensed', 'Unlicensed', false),
		]);

		const { roleOptions } = useServiceAccountRoles();

		expect(roleOptions.value).toEqual([
			{
				type: 'group',
				label: 'System roles',
				items: [{ value: 'global:member', label: 'Member' }],
			},
			{
				type: 'group',
				label: 'Custom roles',
				items: [{ value: 'global:workflow-reader', label: 'Workflow reader' }],
			},
		]);
	});

	it('leaves out the custom roles group when there is no custom role', () => {
		rolesStore.customInstanceRoles = roles([]);

		const { roleOptions } = useServiceAccountRoles();

		expect(roleOptions.value).toEqual([
			{
				type: 'group',
				label: 'System roles',
				items: [{ value: 'global:member', label: 'Member' }],
			},
		]);
	});

	it('names a role by its display name, and Member by its label', () => {
		rolesStore.customInstanceRoles = roles([
			customRole('global:workflow-reader', 'Workflow reader'),
		]);

		const { roleLabel } = useServiceAccountRoles();

		expect(roleLabel('global:member')).toBe('Member');
		expect(roleLabel('global:workflow-reader')).toBe('Workflow reader');
		expect(roleLabel('global:unknown')).toBe('global:unknown');
	});
});
