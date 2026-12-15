import type { PromotionPreview, PromotionResource, PromotionResourceType } from '@n8n/api-types';
import type { IconName } from '@n8n/design-system';

import type { ResourceKey } from './promotionPreview.selection';

/**
 * The resource tree of the promotion preview pages. Each project is a section with one flat list:
 * its own change, its changed folders and its workflows sorted by path, then its dependencies in
 * type order. Resources outside every project, such as global variables, tags and sub-workflows of
 * other projects, share one last section.
 * Each resource appears once, however many workflows use it.
 */

type DependencyType = 'credential' | 'dataTable' | 'variable' | 'tag' | 'subWorkflow';

/**
 * The type run of a row inside its section, for the optional type labels. Folders run with the
 * workflows, because they sort between them by path.
 */
export type PreviewTreeRun = 'workflow' | DependencyType;

export type PreviewTreeItem = {
	/** The resource key, or a section or group id. */
	id: string;
	label: string;
	icon?: IconName;
	/** A section heading groups the resources of one project. */
	kind: 'section' | 'resource';
	children?: PreviewTreeItem[];
	/** A section counts and toggles these resources. Unchanged projects and folders are left out. */
	memberKeys?: ResourceKey[];
	/** The folders that hold the resource, outermost first. Empty at the top of a project. */
	path?: string[];
	/** The name of the project that holds the resource, for its full path. */
	project?: string;
	/** The type run of the row. The project's own change has none: it heads the section. */
	run?: PreviewTreeRun;
};

export type PreviewTreeLabels = {
	/** The last section, for resources outside every project. */
	shared: string;
};

/**
 * Sub-workflows come first, next to the workflows. The others follow the project tabs:
 * credentials, variables, data tables. Tags come last.
 */
const DEPENDENCY_ORDER: readonly DependencyType[] = [
	'subWorkflow',
	'credential',
	'variable',
	'dataTable',
	'tag',
];

const RESOURCE_ICONS: Record<PromotionResourceType, IconName> = {
	project: 'layers',
	folder: 'folder',
	workflow: 'workflow',
	credential: 'key-round',
	dataTable: 'table',
	variable: 'variable',
	tag: 'tags',
};

export function resourceIcon(type: PromotionResourceType): IconName {
	return RESOURCE_ICONS[type];
}

/** Projects and folders hold other resources. */
export const isContainer = (resource: PromotionResource) =>
	resource.type === 'project' || resource.type === 'folder';

/** Projects and folders without a change only give structure. They get no change card. */
function hasCard(resource: PromotionResource): boolean {
	return !isContainer(resource) || resource.change !== 'unchanged';
}

/** The dependency type of a resource, or `null` when it belongs to the project hierarchy. */
function dependencyTypeOf(resource: PromotionResource): DependencyType | null {
	switch (resource.type) {
		case 'project':
		case 'folder':
			return null;
		case 'workflow':
			// Workflows outside the project appear only as sub-workflows that a listed workflow calls.
			return resource.parentKey === null ? 'subWorkflow' : null;
		default:
			return resource.type;
	}
}

/** Compares two lists of names one name at a time, so a folder sorts right above its contents. */
function byPath(a: readonly string[], b: readonly string[]): number {
	for (let index = 0; index < Math.min(a.length, b.length); index++) {
		const order = a[index].localeCompare(b[index], undefined, { sensitivity: 'base' });
		if (order !== 0) return order;
	}
	return a.length - b.length;
}

function toItem(
	resource: PromotionResource,
	path: string[] = [],
	project?: string,
): PreviewTreeItem {
	const run = resource.type === 'project' ? undefined : (dependencyTypeOf(resource) ?? 'workflow');
	return {
		id: resource.key,
		label: resource.name,
		icon: resourceIcon(resource.type),
		kind: 'resource',
		path,
		...(project === undefined ? {} : { project }),
		...(run === undefined ? {} : { run }),
	};
}

/** The names of the folders that hold the resource, outermost first. */
function folderPath(
	resource: PromotionResource,
	byKey: ReadonlyMap<ResourceKey, PromotionResource>,
): string[] {
	const names: string[] = [];
	const seen = new Set<ResourceKey>([resource.key]);
	let parent = resource.parentKey === null ? undefined : byKey.get(resource.parentKey);
	while (parent?.type === 'folder' && !seen.has(parent.key)) {
		names.unshift(parent.name);
		seen.add(parent.key);
		parent = parent.parentKey === null ? undefined : byKey.get(parent.parentKey);
	}
	return names;
}

/** The project that holds the resource, or `null` when it belongs to none. */
function projectKeyOf(
	resource: PromotionResource,
	byKey: ReadonlyMap<ResourceKey, PromotionResource>,
): ResourceKey | null {
	const seen = new Set<ResourceKey>();
	let current: PromotionResource | undefined = resource;
	while (current && !seen.has(current.key)) {
		if (current.type === 'project') return current.key;
		seen.add(current.key);
		current = current.parentKey === null ? undefined : byKey.get(current.parentKey);
	}
	return null;
}

/**
 * What a section heading counts and toggles: every row of the section, the project's own change
 * and the changed folders included.
 */
const memberKeysOf = (members: PromotionResource[]) =>
	members.filter((resource) => !isContainer(resource) || hasCard(resource)).map(({ key }) => key);

/** The dependencies of a section, in type order and then by name. */
function dependencyItems(members: PromotionResource[], project?: string): PreviewTreeItem[] {
	const rank = (resource: PromotionResource) => {
		const type = dependencyTypeOf(resource);
		return type === null ? -1 : DEPENDENCY_ORDER.indexOf(type);
	};
	return members
		.filter((resource) => rank(resource) >= 0)
		.sort((a, b) => rank(a) - rank(b) || byPath([a.name], [b.name]) || a.key.localeCompare(b.key))
		.map((resource) => toItem(resource, [], project));
}

/**
 * The changed folders and the workflows of a section, as one list sorted by path. A folder without
 * a change only gives structure, so it shows in the path of its contents and not as a row.
 */
function pathItems(
	members: PromotionResource[],
	byKey: ReadonlyMap<ResourceKey, PromotionResource>,
	project?: string,
): PreviewTreeItem[] {
	return members
		.filter((resource) => dependencyTypeOf(resource) === null && !isUnchangedFolder(resource))
		.map((resource) => ({ resource, path: folderPath(resource, byKey) }))
		.sort(
			(a, b) =>
				byPath([...a.path, a.resource.name], [...b.path, b.resource.name]) ||
				a.resource.key.localeCompare(b.resource.key),
		)
		.map(({ resource, path }) => toItem(resource, path, project));
}

const isUnchangedFolder = (resource: PromotionResource) =>
	resource.type === 'folder' && resource.change === 'unchanged';

function projectSection(
	project: PromotionResource,
	members: PromotionResource[],
	byKey: ReadonlyMap<ResourceKey, PromotionResource>,
): PreviewTreeItem | undefined {
	// The project's own change is the first row, so it gets a card and its own checkbox.
	const own = project.change === 'unchanged' ? [] : [toItem(project)];
	const children = [
		...own,
		...pathItems(members, byKey, project.name),
		...dependencyItems(members, project.name),
	];
	if (children.length === 0) return undefined;
	return {
		id: `section:${project.key}`,
		label: project.name,
		icon: resourceIcon('project'),
		kind: 'section',
		children,
		memberKeys: memberKeysOf([project, ...members]),
	};
}

export function buildPreviewTree(
	preview: Pick<PromotionPreview, 'resources'>,
	labels: PreviewTreeLabels,
): PreviewTreeItem[] {
	const byKey = new Map(preview.resources.map((resource) => [resource.key, resource]));
	const projects = preview.resources
		.filter(({ type }) => type === 'project')
		.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));

	const members = new Map<ResourceKey | null, PromotionResource[]>();
	for (const resource of preview.resources) {
		if (resource.type === 'project') continue;
		// A sub-workflow of another project is listed only as a reference, so it is shared.
		const projectKey =
			dependencyTypeOf(resource) === 'subWorkflow' ? null : projectKeyOf(resource, byKey);
		members.set(projectKey, [...(members.get(projectKey) ?? []), resource]);
	}

	const sections = projects.flatMap((project) => {
		const section = projectSection(project, members.get(project.key) ?? [], byKey);
		return section ? [section] : [];
	});

	const shared = members.get(null) ?? [];
	const sharedChildren = [...pathItems(shared, byKey), ...dependencyItems(shared)];
	if (sharedChildren.length > 0) {
		sections.push({
			id: 'section:shared',
			label: labels.shared,
			icon: 'globe',
			kind: 'section',
			children: sharedChildren,
			memberKeys: memberKeysOf(shared),
		});
	}
	return sections;
}

/** The order of the change cards. It follows the tree, so the tree and the cards agree. */
export function cardOrder(
	items: readonly PreviewTreeItem[],
	resources: ReadonlyMap<ResourceKey, PromotionResource>,
): ResourceKey[] {
	return flattenPreviewTree(items)
		.map(({ item }) => item)
		.filter((item) => {
			const resource = resources.get(item.id);
			return item.kind === 'resource' && resource !== undefined && hasCard(resource);
		})
		.map((item) => item.id);
}

type PreviewTreeRow = {
	item: PreviewTreeItem;
	/** Nesting below other resources. Sections do not indent their rows. */
	indent: number;
};

/** The rows of the tree, top to bottom. */
export function flattenPreviewTree(
	items: readonly PreviewTreeItem[],
	indent = 0,
): PreviewTreeRow[] {
	return items.flatMap((item) => [
		{ item, indent },
		...(item.children
			? flattenPreviewTree(item.children, item.kind === 'resource' ? indent + 1 : indent)
			: []),
	]);
}
