import {
	PACKAGE_ENTITY_LAYOUT,
	entityIdOfSegment,
	type ManifestEntityCollection,
} from '../n8n-packages/io/manifest-entry';

const BASE_BRANCH_ENTITIES = {
	projects: { ...PACKAGE_ENTITY_LAYOUT.projects, type: 'project', includeRoot: true },
	folders: { ...PACKAGE_ENTITY_LAYOUT.folders, type: 'folder', includeRoot: false },
	workflows: { ...PACKAGE_ENTITY_LAYOUT.workflows, type: 'workflow', includeRoot: false },
	credentials: { ...PACKAGE_ENTITY_LAYOUT.credentials, type: 'credential', includeRoot: true },
	dataTables: { ...PACKAGE_ENTITY_LAYOUT.dataTables, type: 'dataTable', includeRoot: true },
	variables: { ...PACKAGE_ENTITY_LAYOUT.variables, type: 'variable', includeRoot: true },
	tags: { ...PACKAGE_ENTITY_LAYOUT.tags, type: 'tag', includeRoot: true },
} as const satisfies Record<
	Exclude<ManifestEntityCollection, 'agents' | 'skills' | 'preferences'>,
	{ type: string; includeRoot: boolean }
>;

type BaseBranchEntity = (typeof BASE_BRANCH_ENTITIES)[keyof typeof BASE_BRANCH_ENTITIES];

export type PackageFile = Readonly<{
	entityId: string;
	slug: string;
	projectId: string | null;
	fileName: BaseBranchEntity['fileName'];
	path: string;
	blobSha: string;
	type: BaseBranchEntity['type'];
}>;

export const BASE_BRANCH_DIRECTORIES: string[] = Object.values(BASE_BRANCH_ENTITIES)
	.filter(({ includeRoot }) => includeRoot)
	.map(({ directory }) => directory);

const ENTITIES_BY_DIRECTORY = new Map<string, BaseBranchEntity>(
	Object.values(BASE_BRANCH_ENTITIES).map((entity) => [entity.directory, entity]),
);

const SYMLINK_MODE = '120000';

/** The blobs of `git ls-tree -z` output, with their modes and repository paths. */
function treeBlobs(lsTreeOutput: string): Array<{ path: string; blobSha: string; mode: string }> {
	return lsTreeOutput.split('\0').flatMap((record) => {
		const tabIndex = record.indexOf('\t');
		if (tabIndex === -1) return [];
		const [mode, objectType, blobSha] = record.slice(0, tabIndex).split(' ');
		return objectType === 'blob' ? [{ path: record.slice(tabIndex + 1), blobSha, mode }] : [];
	});
}

/**
 * The repository paths of the regular files in `git ls-tree -z` output. A symlink is a blob with
 * mode 120000. A promotion never writes one, so the index leaves it out. The slice read refuses it.
 */
export function repositoryPathsOf(lsTreeOutput: string): string[] {
	return treeBlobs(lsTreeOutput).flatMap(({ path, mode }) => (mode === SYMLINK_MODE ? [] : [path]));
}

export function parseBaseBranchFiles(
	lsTreeOutput: string,
	options: { exportRoot: string; projectId: string },
): PackageFile[] {
	return parsePackageFiles(treeBlobs(lsTreeOutput), {
		exportRoot: options.exportRoot,
		projectIds: [options.projectId],
	});
}

/**
 * Whether a path in the package belongs to the slice of one project: the directory of the
 * project, and every path outside `projects/`.
 */
export function isInProjectSlice(packagePath: string, projectId: string): boolean {
	const [first, second] = packagePath.split('/');
	if (first !== BASE_BRANCH_ENTITIES.projects.directory || second === undefined) return true;
	return entityIdOfSegment(second) === projectId;
}

/**
 * The ids of the credentials that the repository paths hold in the folder of a project other
 * than `projectId`. A slice of `projectId` leaves out these files.
 */
export function credentialIdsOfOtherProjects(
	repositoryPaths: Iterable<string>,
	{ exportRoot, projectId }: { exportRoot: string; projectId: string },
): Set<string> {
	const files = parsePackageFiles(
		[...repositoryPaths].map((path) => ({ path, blobSha: '' })),
		{ exportRoot },
	);
	return new Set(
		files
			.filter(
				(file) => file.type === 'credential' && file.projectId && file.projectId !== projectId,
			)
			.map(({ entityId }) => entityId),
	);
}

/** Without `projectIds`, it keeps the files of every project. */
export function parsePackageFiles(
	packageFiles: Iterable<{ path: string; blobSha: string }>,
	{ exportRoot, projectIds }: { exportRoot: string; projectIds?: readonly string[] },
): PackageFile[] {
	const { projects, folders } = BASE_BRANCH_ENTITIES;
	const wanted = projectIds && new Set(projectIds);
	const files: PackageFile[] = [];
	const rootPrefix = `${exportRoot}/`;

	for (const { path, blobSha } of packageFiles) {
		if (!path.startsWith(rootPrefix)) continue;

		const segments = path.slice(rootPrefix.length).split('/');
		if (segments.length < 3) continue;

		const projectId = segments[0] === projects.directory ? entityIdOfSegment(segments[1]) : null;
		if (projectId !== null) {
			if (wanted && !wanted.has(projectId)) continue;
		} else if (!BASE_BRANCH_DIRECTORIES.includes(segments[0])) {
			continue;
		}

		const fileName = segments[segments.length - 1];
		const entity =
			segments[0] === projects.directory &&
			segments[2] === folders.directory &&
			fileName === folders.fileName
				? folders
				: ENTITIES_BY_DIRECTORY.get(segments[segments.length - 3]);
		if (!entity) continue;
		// Only entity files count. `workflow-metadata.json` holds state, not content.
		if (fileName !== entity.fileName) continue;
		const { type } = entity;

		const entitySegment = segments[segments.length - 2];
		files.push({
			entityId: entityIdOfSegment(entitySegment),
			slug: entitySegment.slice(0, entitySegment.lastIndexOf('-')),
			projectId,
			fileName: entity.fileName,
			path,
			blobSha,
			type,
		});
	}

	return files;
}
