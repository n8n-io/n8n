import type { PolicyAction } from '@n8n/api-types';
import { computed, type Ref } from 'vue';

import type { TypeAccessScope } from './typeAccessScope';
import type { TypeAccessRow } from './typeAccessTable.types';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';

/** The rows and the change flow of one kind, as a tab of a policy page uses them. */
type KindAccess = {
	types: Readonly<Ref<readonly TypeAccessRow[]>>;
	changeAccess: (name: string, access: PolicyAction, label: string) => Promise<void>;
};

/**
 * The access dialogs' view of a policy page, made from the rows of its tabs. A dialog changes
 * access as the table does, so it reviews, saves and reports a change in the same way.
 */
export function useTypeAccessScope(
	// Related types cross kinds, so a dialog needs the access of both.
	accessByKind: Record<RestrictedTypeKind, KindAccess>,
	source: Pick<TypeAccessScope, 'usageOf' | 'catalogNodeOf' | 'reload'>,
): TypeAccessScope {
	const { manageableKinds } = usePolicyAdminAccess();
	const rowsByKind = {
		node: computed(() => new Map(accessByKind.node.types.value.map((row) => [row.name, row]))),
		credential: computed(
			() => new Map(accessByKind.credential.types.value.map((row) => [row.name, row])),
		),
	};
	const rowOf = (kind: RestrictedTypeKind, name: string) => rowsByKind[kind].value.get(name);

	return {
		accessOf: (kind, name) => rowOf(kind, name)?.access,
		isLocked: (kind, name) => rowOf(kind, name)?.editable === false,
		isChecking: (kind, name) => rowOf(kind, name)?.checking ?? false,
		canManage: (kind) => manageableKinds.value.includes(kind),
		setAccess: async (kind, name, action, label) =>
			await accessByKind[kind].changeAccess(name, action, label),
		...source,
	};
}
