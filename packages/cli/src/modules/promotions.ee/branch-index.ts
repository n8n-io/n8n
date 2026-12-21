import { isRecord } from '@n8n/utils/is-record';
import { jsonParse } from 'n8n-workflow';
import path from 'node:path';

import { parsePackageFiles } from './base-branch-files';
import { projectHolding } from './branch-placement';
import { PACKAGE_SUBFOLDER } from './constants';

type BranchEntry = Readonly<{ id: string; target: string }>;

/** Where the branch holds projects, workflows and credentials. A manifest or an index gives it. */
export type BranchPlacements = Readonly<{
	projects?: ReadonlyArray<BranchEntry & { name: string }>;
	workflows?: readonly BranchEntry[];
	credentials?: readonly BranchEntry[];
}>;

/**
 * Where the branch holds each project, workflow, credential and data table, across every project.
 * The targets are package paths, as in a manifest. A project read takes it with the slice of its
 * project, because a move and the owner of a dependency can be in another project.
 */
export type BranchIndex = Readonly<{
	projects: ReadonlyArray<BranchEntry & { name: string }>;
	workflows: readonly BranchEntry[];
	credentials: readonly BranchEntry[];
	dataTables: readonly BranchEntry[];
}>;

/**
 * Builds the index from the repository paths of the package files. It reads only the project
 * files, for their names, so a damaged file of another project cannot stop a project read. A
 * project whose file gives no name takes its id. `readFiles` leaves out a file above the size
 * limit, and that project also takes its id. It can also read no file, when the project files are
 * above the package limits. Without `readFiles`, every project takes its id.
 */
export async function readBranchIndex(
	repositoryPaths: Iterable<string>,
	readFiles?: (paths: readonly string[]) => Promise<Map<string, string>>,
): Promise<BranchIndex> {
	const files = parsePackageFiles(
		[...repositoryPaths].map((filePath) => ({ path: filePath, blobSha: '' })),
		{ exportRoot: PACKAGE_SUBFOLDER },
	);
	const targetOf = (filePath: string) =>
		path.posix.dirname(filePath.slice(PACKAGE_SUBFOLDER.length + 1));
	const entriesOf = (type: 'workflow' | 'credential' | 'dataTable') =>
		files
			.filter((file) => file.type === type)
			.map(({ entityId, path: filePath }) => ({ id: entityId, target: targetOf(filePath) }));

	const projectFiles = files.filter(({ type }) => type === 'project');
	const contents =
		readFiles && projectFiles.length > 0
			? await readFiles(projectFiles.map(({ path: filePath }) => filePath))
			: new Map<string, string>();
	return {
		projects: projectFiles.map(({ entityId, path: filePath }) => ({
			id: entityId,
			target: targetOf(filePath),
			name: projectNameOf(contents.get(filePath)) ?? entityId,
		})),
		workflows: entriesOf('workflow'),
		credentials: entriesOf('credential'),
		dataTables: entriesOf('dataTable'),
	};
}

function projectNameOf(raw: string | undefined): string | undefined {
	if (raw === undefined) return undefined;
	const parsed = jsonParse<unknown>(raw, { fallbackValue: null });
	return isRecord(parsed) && typeof parsed.name === 'string' && parsed.name !== ''
		? parsed.name
		: undefined;
}

/** The ids of the data tables that the branch holds in the folder of a project other than `projectId`. */
export function dataTablesOfOtherProjects(index: BranchIndex, projectId: string): string[] {
	return index.dataTables
		.filter(({ target }) => {
			const holder = projectHolding(index.projects, target);
			return holder !== undefined && holder.id !== projectId;
		})
		.map(({ id }) => id);
}
