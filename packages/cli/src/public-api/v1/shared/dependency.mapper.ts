import { DEPENDENCY_PUBLIC_TYPES } from '@n8n/api-types';
import type {
	DependencyListPublicDto,
	PublicDependencyType,
	ResolvedDependenciesResult,
	ResolvedDependency,
} from '@n8n/api-types';

import { paginateArray } from '@n8n/backend-services';

/**
 * The service resolves and access-filters the full list in memory, so pages are cut from it.
 * The sort makes the order stable between requests, which offset cursors need.
 */
export function toDependencyListPublicDto(
	result: ResolvedDependenciesResult | undefined,
	pagination: { offset: number; limit: number },
): DependencyListPublicDto {
	const dependencies = (result?.dependencies ?? [])
		.filter(isPublicDependency)
		.map(({ type, id, name, projectId }) => ({
			type: DEPENDENCY_PUBLIC_TYPES[type],
			id,
			name,
			...(projectId ? { projectId } : {}),
		}))
		.sort(
			(a, b) =>
				a.type.localeCompare(b.type) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
		);

	return {
		...paginateArray(dependencies, pagination),
		inaccessibleCount: result?.inaccessibleCount ?? 0,
	};
}

function isPublicDependency(
	dependency: ResolvedDependency,
): dependency is ResolvedDependency & { type: PublicDependencyType } {
	return dependency.type in DEPENDENCY_PUBLIC_TYPES;
}
