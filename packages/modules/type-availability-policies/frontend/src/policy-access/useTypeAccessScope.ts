import type { PolicyAction } from '@n8n/api-types';

import type { TypeAccessScope } from './typeAccessScope';
import type { TypeAccessRow } from './typeAccessTable.types';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import type { RestrictedTypeKind, TypeAccessSetBy } from '../type-availability-policies.constants';

/** The rows and the change flow of one kind, as a tab of a policy page uses them. */
type KindAccess = {
	rowOf: (name: string) => (TypeAccessRow & { setBy?: TypeAccessSetBy }) | undefined;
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
	const rowOf = (kind: RestrictedTypeKind, name: string) => accessByKind[kind].rowOf(name);

	return {
		accessOf: (kind, name) => rowOf(kind, name)?.access,
		isLocked: (kind, name) => rowOf(kind, name)?.editable === false,
		isChecking: (kind, name) => rowOf(kind, name)?.checking ?? false,
		canManage: (kind) => manageableKinds.value.includes(kind),
		setByOf: (kind, name) => rowOf(kind, name)?.setBy,
		setAccess: async (kind, name, action, label) =>
			await accessByKind[kind].changeAccess(name, action, label),
		...source,
	};
}
