import type { PromotionPreview, PromotionResource, PromotionResourceType } from '@n8n/api-types';
import type { IconName } from '@n8n/design-system';

import type { ResourceKey } from './promotionPreview.selection';

/**
 * The resource tree of the promotion preview pages. Each project is a section: its own change,
 * its folders and workflows, then its dependencies by type. Resources outside every project, such
 * as global variables, tags and sub-workflows of other projects, share one last section.
 * Each resource appears once, however many workflows use it.
 */

export type PreviewTreeGroup = 'credential' | 'dataTable' | 'variable' | 'tag' | 'subWorkflow';

export type PreviewTreeItem = {
	/** The resource key, or a section or group id. */
	id: string;
	label: string;
	icon?: IconName;
	/** A section heading groups resources: by project, and inside a project by type. */
	kind: 'section' | 'resource';
	children?: PreviewTreeItem[];
	/** A section counts and toggles these resources. Projects and folders are left out. */
	memberKeys?: ResourceKey[];
	/** The rows of a project section indent below its heading. */
	indentChildren?: boolean;
};

export type PreviewTreeLabels = {
	/** The last section, for resources outside every project. */
	shared: string;
	group: (group: PreviewTreeGroup) => string;
};

/**
 * Sub-workflows come first, next to the workflows. The others follow the project tabs:
 * credentials, variables, data tables. Tags come last.
 */
const GROUP_ORDER: readonly PreviewTreeGroup[] = [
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

/** The dependency group of a resource, or `null` when it belongs to the project hierarchy. */
function groupOf(resource: PromotionResource): PreviewTreeGroup | null {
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

function byFolderThenName(a: PromotionResource, b: PromotionResource) {
	return (
		Number(b.type === 'folder') - Number(a.type === 'folder') ||
		a.name.localeCompare(b.name) ||
		a.key.localeCompare(b.key)
	);
}

function toItem(resource: PromotionResource, children?: PreviewTreeItem[]): PreviewTreeItem {
	return {
		id: resource.key,
		label: resource.name,
		icon: resourceIcon(resource.type),
		kind: 'resource',
		...(children && children.length > 0 ? { children } : {}),
	};
}

function hierarchyItems(resources: PromotionResource[]): PreviewTreeItem[] {
	const keys = new Set(resources.map((resource) => resource.key));
	const childrenOf = new Map<ResourceKey | null, PromotionResource[]>();
	for (const resource of resources) {
		// A parent outside the listed resources would hide the item, so it moves to the top level.
		const parentKey =
			resource.parentKey !== null && keys.has(resource.parentKey) ? resource.parentKey : null;
		const siblings = childrenOf.get(parentKey) ?? [];
		siblings.push(resource);
		childrenOf.set(parentKey, siblings);
	}

	const build = (parentKey: ResourceKey | null): PreviewTreeItem[] =>
		(childrenOf.get(parentKey) ?? [])
			.sort(byFolderThenName)
			.map((resource) => toItem(resource, build(resource.key)));
	return build(null);
}

function changedWithParents(resources: PromotionResource[]): PromotionResource[] {
	const byKey = new Map(resources.map((resource) => [resource.key, resource]));
	const kept = new Set<ResourceKey>();
	for (const resource of resources) {
		if (resource.change === 'unchanged') continue;
		let current: PromotionResource | undefined = resource;
		while (current && !kept.has(current.key)) {
			kept.add(current.key);
			current = current.parentKey === null ? undefined : byKey.get(current.parentKey);
		}
	}
	return resources.filter(({ key }) => kept.has(key));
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
 * A section heading counts and toggles the resources a user picks. Projects and folders follow the
 * resources inside them, so they are left out.
 */
const memberKeysOf = (members: PromotionResource[]) =>
	members.filter((resource) => !isContainer(resource)).map(({ key }) => key);

/** The dependencies of a section, one group for each type. */
function typeGroups(
	members: PromotionResource[],
	idSuffix: string,
	labels: PreviewTreeLabels,
): PreviewTreeItem[] {
	const groups = new Map<PreviewTreeGroup, PromotionResource[]>();
	for (const resource of members) {
		const group = groupOf(resource);
		if (group === null) continue;
		groups.set(group, [...(groups.get(group) ?? []), resource]);
	}
	return GROUP_ORDER.flatMap((group) => {
		const resources = groups.get(group);
		if (!resources) return [];
		return [
			{
				id: `group:${group}${idSuffix}`,
				label: labels.group(group),
				kind: 'section' as const,
				children: [...resources].sort(byFolderThenName).map((resource) => toItem(resource)),
				memberKeys: resources.map(({ key }) => key),
			},
		];
	});
}

/** The folders and workflows of a section, nested as in the project. */
function hierarchyOf(members: PromotionResource[]): PreviewTreeItem[] {
	const hierarchy = members.filter((resource) => groupOf(resource) === null);
	// Without a workflow, an unchanged folder holds nothing to show, so only changed ones and their
	// parents stay.
	return hierarchyItems(
		hierarchy.some(({ type }) => type === 'workflow') ? hierarchy : changedWithParents(hierarchy),
	);
}

function projectSection(
	project: PromotionResource,
	members: PromotionResource[],
	labels: PreviewTreeLabels,
): PreviewTreeItem | undefined {
	// The project's own change is the first row, so it gets a card and its own checkbox.
	const own = project.change === 'unchanged' ? [] : [toItem(project)];
	const children = [
		...own,
		...hierarchyOf(members),
		...typeGroups(members, `:${project.key}`, labels),
	];
	if (children.length === 0) return undefined;
	return {
		id: `section:${project.key}`,
		label: project.name,
		icon: resourceIcon('project'),
		kind: 'section',
		children,
		memberKeys: memberKeysOf(members),
		indentChildren: true,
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
		const projectKey = groupOf(resource) === 'subWorkflow' ? null : projectKeyOf(resource, byKey);
		members.set(projectKey, [...(members.get(projectKey) ?? []), resource]);
	}

	const sections = projects.flatMap((project) => {
		const section = projectSection(project, members.get(project.key) ?? [], labels);
		return section ? [section] : [];
	});

	const shared = members.get(null) ?? [];
	const sharedChildren = [...hierarchyOf(shared), ...typeGroups(shared, '', labels)];
	if (sharedChildren.length > 0) {
		sections.push({
			id: 'section:shared',
			label: labels.shared,
			icon: 'globe',
			kind: 'section',
			children: sharedChildren,
			memberKeys: memberKeysOf(shared),
			indentChildren: true,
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
	/** Nesting below projects and folders. Section and group headings do not indent. */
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
			? flattenPreviewTree(
					item.children,
					item.kind === 'resource' || item.indentChildren ? indent + 1 : indent,
				)
			: []),
	]);
}
