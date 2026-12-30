import { isInProjectSlice, parseBaseBranchFiles, repositoryPathsOf } from '../base-branch-files';
import { dataTablesOfOtherProjects, readBranchIndex } from '../branch-index';

describe('readBranchIndex', () => {
	it('places workflows, credentials and data tables of every project, and names each project from its file', async () => {
		const readFiles = vi.fn(
			async (paths: readonly string[]) =>
				new Map(
					paths.flatMap((path) =>
						path === 'n8n/projects/alpha-p1/project.json'
							? [[path, JSON.stringify({ id: 'p1', name: 'Alpha' })] as const]
							: [],
					),
				),
		);

		const index = await readBranchIndex(
			[
				'n8n/manifest.json',
				'n8n/projects/alpha-p1/project.json',
				'n8n/projects/alpha-p1/workflows/sync-w1/workflow.json',
				'n8n/projects/alpha-p1/workflows/sync-w1/workflow-metadata.json',
				'n8n/projects/alpha-p1/credentials/key-c1/credential.json',
				'n8n/projects/alpha-p1/data-tables/orders-t1/data-table.json',
				'n8n/projects/beta-p2/project.json',
				'n8n/projects/beta-p2/folders/ops-f1/workflows/report-w2/workflow.json',
				'n8n/credentials/global-c2/credential.json',
				'n8n/data-tables/leads-t2/data-table.json',
			],
			readFiles,
		);

		expect(readFiles).toHaveBeenCalledExactlyOnceWith([
			'n8n/projects/alpha-p1/project.json',
			'n8n/projects/beta-p2/project.json',
		]);
		expect(index).toEqual({
			projects: [
				{ id: 'p1', name: 'Alpha', target: 'projects/alpha-p1' },
				// The file of beta is not read (for example, it is above the size limit), so beta takes its id.
				{ id: 'p2', name: 'p2', target: 'projects/beta-p2' },
			],
			workflows: [
				{ id: 'w1', target: 'projects/alpha-p1/workflows/sync-w1' },
				{ id: 'w2', target: 'projects/beta-p2/folders/ops-f1/workflows/report-w2' },
			],
			credentials: [
				{ id: 'c1', target: 'projects/alpha-p1/credentials/key-c1' },
				{ id: 'c2', target: 'credentials/global-c2' },
			],
			dataTables: [
				{ id: 't1', target: 'projects/alpha-p1/data-tables/orders-t1' },
				{ id: 't2', target: 'data-tables/leads-t2' },
			],
		});
	});

	it('names a project whose file is not valid JSON by its id', async () => {
		const index = await readBranchIndex(
			['n8n/projects/alpha-p1/project.json'],
			async (paths) => new Map(paths.map((path) => [path, 'not json'])),
		);

		expect(index.projects).toEqual([{ id: 'p1', name: 'p1', target: 'projects/alpha-p1' }]);
	});

	it.each([
		['has no name', '{"id":"p1"}'],
		['has an empty name', '{"id":"p1","name":""}'],
		['has a name that is not a string', '{"id":"p1","name":42}'],
	])('names a project whose file %s by its id', async (_, content) => {
		const index = await readBranchIndex(
			['n8n/projects/alpha-p1/project.json'],
			async (paths) => new Map(paths.map((path) => [path, content])),
		);

		expect(index.projects).toEqual([{ id: 'p1', name: 'p1', target: 'projects/alpha-p1' }]);
	});

	it('reads no project file without a reader, and names each project by its id', async () => {
		const index = await readBranchIndex([
			'n8n/projects/alpha-p1/project.json',
			'n8n/projects/alpha-p1/workflows/sync-w1/workflow.json',
		]);

		expect(index).toEqual({
			projects: [{ id: 'p1', name: 'p1', target: 'projects/alpha-p1' }],
			workflows: [{ id: 'w1', target: 'projects/alpha-p1/workflows/sync-w1' }],
			credentials: [],
			dataTables: [],
		});
	});

	it('reads no file when the branch holds no project', async () => {
		const readFiles = vi.fn();

		const index = await readBranchIndex(['n8n/manifest.json'], readFiles);

		expect(index).toEqual({ projects: [], workflows: [], credentials: [], dataTables: [] });
		expect(readFiles).not.toHaveBeenCalled();
	});
});

describe('repositoryPathsOf', () => {
	it('lists the regular files and leaves out a symlink and a submodule', () => {
		const lsTreeOutput =
			[
				'100644 blob a1\tn8n/projects/alpha-p1/workflows/sync-w1/workflow.json',
				'120000 blob b1\tn8n/projects/beta-p2/workflows/link-w2/workflow.json',
				'160000 commit c1\tn8n/projects/beta-p2/vendor',
			].join('\0') + '\0';

		expect(repositoryPathsOf(lsTreeOutput)).toEqual([
			'n8n/projects/alpha-p1/workflows/sync-w1/workflow.json',
		]);
	});
});

describe('parseBaseBranchFiles', () => {
	it('keeps a symlink of the project, so the slice read can refuse it', () => {
		const lsTreeOutput =
			['120000 blob b1\tn8n/projects/beta-p2/workflows/link-w2/workflow.json'].join('\0') + '\0';

		const files = parseBaseBranchFiles(lsTreeOutput, { exportRoot: 'n8n', projectId: 'p2' });

		expect(files.map(({ entityId, type }) => ({ entityId, type }))).toEqual([
			{ entityId: 'w2', type: 'workflow' },
		]);
	});
});

describe('isInProjectSlice', () => {
	it.each([
		['manifest.json', true],
		['projects/alpha-p1/project.json', true],
		['projects/alpha-p1/workflows/sync-w1/workflow.json', true],
		['projects/beta-p2/workflows/report-w2/workflow.json', false],
		['projects/beta-p2/project.json', false],
		['credentials/global-c2/credential.json', true],
		['tags/urgent-t1/tag.json', true],
	])('%s is in the slice of p1: %s', (packagePath, inSlice) => {
		expect(isInProjectSlice(packagePath, 'p1')).toBe(inSlice);
	});
});

describe('dataTablesOfOtherProjects', () => {
	it('lists only the tables in the folder of another project', async () => {
		const index = await readBranchIndex([
			'n8n/projects/alpha-p1/project.json',
			'n8n/projects/alpha-p1/data-tables/orders-t1/data-table.json',
			'n8n/projects/alpha-p10/project.json',
			'n8n/projects/alpha-p10/data-tables/leads-t2/data-table.json',
			'n8n/data-tables/shared-t3/data-table.json',
		]);

		expect(dataTablesOfOtherProjects(index, 'p1')).toEqual(['t2']);
		expect(dataTablesOfOtherProjects(index, 'p10')).toEqual(['t1']);
		// The top-level table t3 is in no project folder, so the push of any project can write it.
		expect(dataTablesOfOtherProjects(index, 'p2')).toEqual(['t1', 't2']);
	});
});
