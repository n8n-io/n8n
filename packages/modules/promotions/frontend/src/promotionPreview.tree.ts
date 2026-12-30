import type {
	PromotionDependencyWarning,
	PromotionMissingDependency,
	PromotionPreview,
	PromotionResource,
	PromotionResourceType,
} from '@n8n/api-types';
import type { IconName } from '@n8n/design-system';

import type { ResourceKey } from './promotionPreview.selection';

/**
 * The resource tree of the promotion preview pages. Projects, folders and workflows follow the
 * project hierarchy: under the heading "Workflows" when the project has workflows, and as a plain
 * project row when it has none. The workflows of other projects that listed workflows use have
 * their own section "Workflows used from other projects", grouped by project. The other
 * dependencies are grouped by type and appear once, however many workflows use them.
 */

export type PreviewTreeGroup = 'credential' | 'dataTable' | 'variable' | 'tag';

export type PreviewTreeItem = {
	/** The resource key, or a section or group id. */
	id: string;
	label: string;
	icon?: IconName;
	/** A section heading groups resources: workflows by project and folder, the others by type. */
	kind: 'section' | 'resource';
	children?: PreviewTreeItem[];
	/** A section counts these resources: workflows only in "Workflows", never projects or folders. */
	memberKeys?: ResourceKey[];
	/**
	 * A dependency that the operation leaves out, so users cannot select it. The row is locked:
	 * unchecked, disabled and muted, with the reason on a lock.
	 */
	locked?: LockedDependency;
	/**
	 * A label row that users cannot select or open: the project of outside workflows, or the one
	 * row for the projects that users may not know.
	 */
	plain?: 'project' | 'ownPersonalProject' | 'otherProjects';
	/**
	 * A row of the section of the workflows of other projects. Users never select these workflows or their
	 * project rows, so the rows have no checkbox.
	 */
	outside?: true;
};

export type LockedDependency = Pick<
	PromotionMissingDependency,
	'kind' | 'group' | 'reason' | 'accessible' | 'project'
>;

/** The groups of a dependency that the operation leaves out, and that the tree shows as locked. */
const LOCKED_GROUPS = new Set<PromotionMissingDependency['group']>([
	'personal',
	'outside-access',
	'other-project',
]);

/** The groups follow the project tabs: credentials, variables, data tables. Tags come last. */
const GROUP_ORDER: readonly PreviewTreeGroup[] = ['credential', 'variable', 'dataTable', 'tag'];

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

/** A workflow of another project, which the preview lists only because a listed workflow calls it. */
export const isOutsideWorkflow = (resource: PromotionResource) =>
	resource.type === 'workflow' && resource.parentKey === null;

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
		case 'workflow':
			return null;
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

function toItem(
	resource: PromotionResource,
	children?: PreviewTreeItem[],
	locked?: LockedDependency,
): PreviewTreeItem {
	return {
		id: resource.key,
		label: resource.name,
		icon: resourceIcon(resource.type),
		kind: 'resource',
		...(children && children.length > 0 ? { children } : {}),
		...(locked ? { locked } : {}),
	};
}

const toLocked = ({
	kind,
	group,
	reason,
	accessible,
	project,
}: PromotionMissingDependency): LockedDependency => ({
	kind,
	group,
	reason,
	accessible,
	...(project ? { project } : {}),
});

/** A dependency that the operation leaves out. It has no resource, so the tree adds a row for it. */
function lockedItem(dependency: PromotionMissingDependency): PreviewTreeItem {
	return {
		id: `locked:${dependency.kind}:${dependency.id ?? dependency.name}`,
		label: dependency.name,
		icon: resourceIcon(dependency.kind),
		kind: 'resource',
		locked: toLocked(dependency),
	};
}

/**
 * The left-out dependencies of one kind that have no resource in the preview. The check can have
 * more than one entry for a dependency, one for each reason. The tree has one row for each.
 */
function leftOutOf(
	kind: PromotionMissingDependency['kind'],
	dependencies: readonly PromotionMissingDependency[],
	known: ReadonlySet<ResourceKey>,
): PromotionMissingDependency[] {
	const byId = new Map<string, PromotionMissingDependency>();
	for (const entry of dependencies) {
		if (entry.kind !== kind || !LOCKED_GROUPS.has(entry.group)) continue;
		if (entry.id && known.has(`${kind}:${entry.id}`)) continue;
		const id = entry.id ?? entry.name;
		if (!byId.has(id)) byId.set(id, entry);
	}
	return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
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

/** A workflow of another project. The user can access its project, or cannot. */
type OutsideWorkflow = {
	item: PreviewTreeItem;
	project?: { id: string; name: string };
	ownPersonal?: boolean;
};

/**
 * The workflows of other projects. One that belongs to a project that the user may know is under a
 * row with the name of the project. The others share one row, "Other projects", which comes last.
 * The tree never shows an owner. Only a workflow that the check lists is locked.
 */
function outsideWorkflowRows(
	resources: readonly PromotionResource[],
	dependencies: readonly PromotionMissingDependency[],
	known: ReadonlySet<ResourceKey>,
	otherProjectsLabel: string,
	ownPersonalProjectLabel?: string,
	missingOnly = false,
): PreviewTreeItem[] {
	const dependencyOf = new Map<string, (typeof dependencies)[number]>(
		dependencies.flatMap((entry) =>
			entry.kind === 'workflow' && entry.id ? [[`workflow:${entry.id}`, entry] as const] : [],
		),
	);
	const outside: OutsideWorkflow[] = [
		...resources.flatMap((resource): OutsideWorkflow[] => {
			const entry = dependencyOf.get(resource.key);
			const ownPersonal = resource.ownPersonalProject === true;
			if (!entry) {
				if (missingOnly) return [];
				return [{ item: toItem(resource), project: resource.ownerProject, ownPersonal }];
			}
			return [
				{
					item: toItem(resource, undefined, toLocked(entry)),
					project: entry.project,
					ownPersonal,
				},
			];
		}),
		...leftOutOf('workflow', dependencies, known).map(
			(entry): OutsideWorkflow => ({ item: lockedItem(entry), project: entry.project }),
		),
	];
	if (outside.length === 0) return [];

	const byProject = new Map<string, { name: string; items: PreviewTreeItem[] }>();
	const others: PreviewTreeItem[] = [];
	const ownPersonal: PreviewTreeItem[] = [];
	for (const { item: listed, project, ownPersonal: isOwnPersonal } of outside) {
		const item: PreviewTreeItem = { ...listed, outside: true };
		if (!project && isOwnPersonal && ownPersonalProjectLabel) {
			ownPersonal.push(item);
			continue;
		}
		if (!project) {
			others.push(item);
			continue;
		}
		const entry = byProject.get(project.id) ?? { name: project.name, items: [] };
		entry.items.push(item);
		byProject.set(project.id, entry);
	}
	const byLabel = (a: PreviewTreeItem, b: PreviewTreeItem) => a.label.localeCompare(b.label);
	const row = (
		id: string,
		label: string,
		items: PreviewTreeItem[],
		plain: NonNullable<PreviewTreeItem['plain']> = 'project',
	): PreviewTreeItem => ({
		id: `locked-project:${id}`,
		label,
		icon: resourceIcon('project'),
		kind: 'resource',
		plain,
		outside: true,
		children: items.sort(byLabel),
	});
	return [
		...[...byProject]
			.sort(([, a], [, b]) => a.name.localeCompare(b.name))
			.map(([id, { name, items }]) => row(id, name, items)),
		...(ownPersonal.length > 0 && ownPersonalProjectLabel
			? [row('own-personal', ownPersonalProjectLabel, ownPersonal, 'ownPersonalProject')]
			: []),
		...(others.length > 0 ? [row('other', otherProjectsLabel, others, 'otherProjects')] : []),
	];
}

export function buildPreviewTree(
	preview: Pick<PromotionPreview, 'resources'>,
	labels: {
		workflows: string;
		workflowDependencies: string;
		/** The row for outside workflows of projects that users may not know. */
		otherProjects: string;
		ownPersonalProject?: string;
		group: (group: PreviewTreeGroup) => string;
	},
	dependencies: readonly PromotionMissingDependency[] = [],
	/** The dependencies that listed workflows use and that no longer exist on the source. */
	warnings: readonly PromotionDependencyWarning[] = [],
	options: {
		/** Lists only the workflows of other projects that `dependencies` names as missing. */
		missingOnly?: boolean;
	} = {},
): PreviewTreeItem[] {
	// A deleted sub-workflow has no project. The Issues tab lists it, so the tree does not show it
	// as a workflow of another project.
	const deleted = new Set(
		warnings.flatMap(({ kind, id }) => (kind === 'workflow' && id ? [`workflow:${id}`] : [])),
	);
	const hierarchy: PromotionResource[] = [];
	const outsideResources: PromotionResource[] = [];
	const groups = new Map<PreviewTreeGroup, PromotionResource[]>();
	for (const resource of preview.resources) {
		const group = groupOf(resource);
		// Every workflow of another project goes to its own section. A workflow that users can
		// select keeps its checkbox, so it stays with the workflows.
		if (isOutsideWorkflow(resource) && !resource.selectable) {
			if (!deleted.has(resource.key)) outsideResources.push(resource);
		} else if (group === null) hierarchy.push(resource);
		else {
			const members = groups.get(group) ?? [];
			members.push(resource);
			groups.set(group, members);
		}
	}

	const sections: PreviewTreeItem[] = [];
	const known = new Set(preview.resources.map(({ key }) => key));
	const outsideRows = outsideWorkflowRows(
		outsideResources,
		dependencies,
		known,
		labels.otherProjects,
		labels.ownPersonalProject,
		options.missingOnly,
	);
	if (hierarchy.some(({ type }) => type === 'workflow')) {
		sections.push({
			id: 'section:workflows',
			label: labels.workflows,
			kind: 'section',
			children: hierarchyItems(hierarchy),
			memberKeys: hierarchy.filter(({ type }) => type === 'workflow').map(({ key }) => key),
		});
	} else {
		// Without a workflow the project is not a list of workflows. Its own row stands at the top,
		// with the folders below it, so a project or a credential promote does not read "Workflows".
		// An unchanged project or folder then holds nothing to show, so only changed ones and their
		// parents stay.
		sections.push(...hierarchyItems(changedWithParents(hierarchy)));
	}
	if (outsideRows.length > 0) {
		sections.push({
			id: 'section:workflowDependencies',
			label: labels.workflowDependencies,
			kind: 'section',
			children: outsideRows,
		});
	}

	for (const group of GROUP_ORDER) {
		const members = groups.get(group) ?? [];
		const locked =
			group === 'credential' || group === 'dataTable'
				? leftOutOf(group, dependencies, known).map(lockedItem)
				: [];
		if (members.length === 0 && locked.length === 0) continue;
		sections.push({
			id: `group:${group}`,
			label: labels.group(group),
			kind: 'section',
			// A locked row is the last item of its group.
			children: [
				...[...members].sort(byFolderThenName).map((resource) => toItem(resource)),
				...locked,
			],
			memberKeys: members.map(({ key }) => key),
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
			? flattenPreviewTree(item.children, item.kind === 'resource' ? indent + 1 : indent)
			: []),
	]);
}
