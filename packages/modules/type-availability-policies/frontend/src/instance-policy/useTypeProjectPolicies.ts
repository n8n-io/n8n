import type { PolicyAction, PolicyProject, TypeProjectPoliciesResponse } from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { singleFlight } from '@n8n/utils/promise/single-flight';
import { computed, shallowRef } from 'vue';

const NO_PROJECTS: PolicyProject[] = [];

/**
 * The team projects that restrict each type of one kind, for the instance policy page.
 * `restrictedByOf` returns `null` until the lists load, or when they do not load, so the cells show
 * no value.
 */
export function useTypeProjectPolicies(fetchLists: () => Promise<TypeProjectPoliciesResponse>) {
	const lists = shallowRef<TypeProjectPoliciesResponse | null>(null);
	const reads = useLatestFetch();
	let requested = false;

	// The answer to the latest request wins, so an answer from before a save cannot replace one from
	// after it.
	async function read(): Promise<void> {
		const isLatest = reads.next();
		try {
			const response = await fetchLists();
			if (isLatest()) lists.value = response;
		} catch {
			// Callers show no value instead of the lists of an earlier load, which can be out of date.
			if (isLatest()) lists.value = null;
		}
	}

	// Overlapping loads share one request.
	const load = singleFlight(async () => {
		requested = true;
		await read();
	});

	/**
	 * Reads the lists again after the instance policy changes. The server lists the projects that opt
	 * in to a type only while the instance lets projects decide it. Without an earlier load, it reads
	 * nothing, because the page may not have the scopes to read the lists.
	 */
	async function reload(): Promise<void> {
		if (requested) await read();
	}

	function projectOf(projectId: string): PolicyProject | undefined {
		const projects = lists.value?.projects;
		return projects && Object.hasOwn(projects, projectId) ? projects[projectId] : undefined;
	}

	// Resolved once for each load, so a row keeps the same array and its cell does not render again.
	// A map holds own keys only, so a type named like an `Object.prototype` key has no entry.
	const resolved = computed(() => {
		if (lists.value === null) return null;
		// The server sends the projects in name order.
		const all = Object.values(lists.value.projects);
		const entries = Object.entries(lists.value.types);
		return {
			all,
			restrictedBy: new Map(
				entries.map(([typeName, entry]) => [
					typeName,
					entry.restrictedBy.flatMap((id) => projectOf(id) ?? []),
				]),
			),
			// Only a type that a project opts in to needs an entry. `restrictedByOf` reads every project
			// for the others.
			notOptedIn: new Map(
				entries.flatMap(([typeName, entry]): Array<[string, PolicyProject[]]> => {
					if (entry.optedInBy.length === 0) return [];
					const optedIn = new Set(entry.optedInBy);
					return [[typeName, all.filter((project) => !optedIn.has(project.projectId))]];
				}),
			),
		};
	});

	/**
	 * In project name order. A type that projects decide is restricted in each project that does not
	 * opt in to it. Otherwise only a project whose own policy denies the type restricts it.
	 */
	function restrictedByOf(typeName: string, access: PolicyAction): PolicyProject[] | null {
		const value = resolved.value;
		if (value === null) return null;
		if (access === 'delegate') return value.notOptedIn.get(typeName) ?? value.all;
		return value.restrictedBy.get(typeName) ?? NO_PROJECTS;
	}

	/** Every team project, restricting or not. */
	const projectCount = computed(() => resolved.value?.all.length ?? 0);

	return { load, reload, restrictedByOf, projectOf, projectCount };
}
