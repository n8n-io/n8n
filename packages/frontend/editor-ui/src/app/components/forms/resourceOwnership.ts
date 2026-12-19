/**
 * The ownership filter of the Overview lists.
 * - '' (All): every item the user can access.
 * - 'mine': the items in the user's Personal project.
 * - 'sharedWithMe': the items that other users shared with the user directly.
 *   Access through project membership does not count.
 */
export type ResourceOwnership = '' | 'mine' | 'sharedWithMe';

/** Reads an ownership value from the URL query. Old links use `sharedWithMe=true`. */
export function parseResourceOwnership(
	ownership: unknown,
	sharedWithMe?: unknown,
): ResourceOwnership {
	if (ownership === 'mine' || ownership === 'sharedWithMe') return ownership;
	return sharedWithMe === 'true' ? 'sharedWithMe' : '';
}

/**
 * The scope of the Home lists, as one value: every project, the Personal project, the items
 * shared with the user, or one team project (`project:<id>`).
 */
export type ResourceScope = 'all' | 'personal' | 'sharedWithMe' | `project:${string}`;

/** Reads the scope from the ownership filter and the project filter. */
export function scopeFromFilters(ownership: ResourceOwnership, homeProject: string): ResourceScope {
	if (ownership === 'mine') return 'personal';
	if (ownership === 'sharedWithMe') return 'sharedWithMe';
	if (homeProject) return `project:${homeProject}`;
	return 'all';
}

/** Turns a scope into the ownership filter and the project filter. */
export function scopeToFilters(scope: ResourceScope): {
	ownership: ResourceOwnership;
	homeProject: string;
} {
	if (scope === 'personal') return { ownership: 'mine', homeProject: '' };
	if (scope === 'sharedWithMe') return { ownership: 'sharedWithMe', homeProject: '' };
	if (scope.startsWith('project:')) {
		return { ownership: '', homeProject: scope.slice('project:'.length) };
	}
	return { ownership: '', homeProject: '' };
}
