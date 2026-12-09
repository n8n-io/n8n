import type { PolicyAction, ProjectTypeAccess } from '@n8n/api-types';

import type { TypeAccessSetBy } from '../type-availability-policies.constants';

/** A project can only restrict more, so it cannot lift what the instance restricts. */
export function isLockedByInstance({ scope, access }: ProjectTypeAccess): boolean {
	return scope === 'instance' && access === 'deny';
}

/**
 * Who decides the access of a type in a project. `picked` is an access that the admin chose and
 * the server has not confirmed yet: it shows who will set it.
 */
export function setByOf(type: ProjectTypeAccess, picked?: PolicyAction): TypeAccessSetBy {
	if (picked !== undefined) return picked === 'deny' ? 'project' : 'instance';
	if (isLockedByInstance(type)) return 'lockedByInstance';
	return type.scope === 'project' ? 'project' : 'instance';
}
