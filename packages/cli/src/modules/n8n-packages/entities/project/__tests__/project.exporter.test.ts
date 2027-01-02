import type { Project, User } from '@n8n/db';
import type { Readable } from 'node:stream';
import { mock } from 'vitest-mock-extended';

import type { FolderFinderService } from '@n8n/backend-services';
import type { ProjectService } from '@/services/project.service.ee';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import type { PackageWriter } from '../../../io/package-writer';
import type { FolderExporter } from '../../folder/folder.exporter';
import type { WorkflowExporter } from '../../workflow/workflow.exporter';
import { ProjectShellExporter } from '../project-shell.exporter';
import { ProjectExporter } from '../project.exporter';
import { ProjectSerializer } from '../project.serializer';

const user = mock<User>({ id: 'user-1' });

function makeProject(overrides: Partial<Project> = {}): Project {
	return {
		id: 'projectbilling01',
		name: 'billing',
		type: 'team',
		description: null,
		icon: null,
		createdAt: new Date('2024-01-01T00:00:00.000Z'),
		...overrides,
	} as Project;
}

class CapturingWriter implements PackageWriter {
	readonly files: Array<{ path: string; content: string }> = [];

	readonly directories: string[] = [];

	writeFile(path: string, content: string | Buffer): void {
		this.files.push({ path, content: content.toString() });
	}

	writeDirectory(path: string): void {
		this.directories.push(path);
	}

	finalize(): Readable {
		throw new Error('not used in this test');
	}
}

function makeExporter({
	projects = [],
}: {
	projects?: Project[];
} = {}) {
	const projectService = mock<ProjectService>();

	projectService.findProjectsByIdsForUser.mockImplementation(async (_user, projectIds) => {
		const accessibleProjects = projects.filter((project) => projectIds.includes(project.id));
		return [...accessibleProjects].sort((left, right) => {
			const createdAtDiff = left.createdAt.getTime() - right.createdAt.getTime();
			return createdAtDiff !== 0 ? createdAtDiff : left.id.localeCompare(right.id);
		});
	});
	projectService.findExistingProjectIds.mockResolvedValue(new Set());

	const folderFinder = mock<FolderFinderService>();
	folderFinder.findFolderIdsInProject.mockResolvedValue([]);

	const workflowFinder = mock<WorkflowFinderService>();
	workflowFinder.findRootWorkflowIdsInProject.mockResolvedValue([]);
	workflowFinder.findAllWorkflowIdsForUser.mockResolvedValue([]);

	const folderExporter = mock<FolderExporter>();
	const workflowExporter = mock<WorkflowExporter>();

	const exporter = new ProjectExporter(
		projectService,
		new ProjectShellExporter(new ProjectSerializer()),
		folderFinder,
		workflowFinder,
		folderExporter,
		workflowExporter,
	);
	return {
		exporter,
		projectService,
		folderFinder,
		workflowFinder,
		folderExporter,
		workflowExporter,
	};
}

describe('ProjectExporter', () => {
	it('checks project:export scope for the requested projects', async () => {
		const project = makeProject();
		const { exporter, projectService, workflowFinder } = makeExporter({ projects: [project] });
		const writer = new CapturingWriter();

		await exporter.export({
			user,
			projectIds: [project.id],
			writer,
			includeTags: true,
			versionPolicy: 'latest',
			includeArchived: false,
		});

		expect(projectService.findProjectsByIdsForUser).toHaveBeenCalledWith(
			user,
			[project.id],
			['project:export'],
		);
		expect(workflowFinder.findRootWorkflowIdsInProject).toHaveBeenCalledWith(project.id, {
			includeArchived: false,
		});
	});

	it('includes archived workflows when requested', async () => {
		const project = makeProject();
		const { exporter, workflowFinder } = makeExporter({ projects: [project] });

		await exporter.export({
			user,
			projectIds: [project.id],
			writer: new CapturingWriter(),
			includeTags: true,
			versionPolicy: 'latest',
			includeArchived: true,
		});

		expect(workflowFinder.findRootWorkflowIdsInProject).toHaveBeenCalledWith(project.id, {
			includeArchived: true,
		});
	});

	describe('workflowIds selection', () => {
		const emptyRequirements = {
			credentials: [],
			dataTables: [],
			variables: [],
			tags: [],
			nodeTypes: [],
		};

		it('writes the project shell only for an empty folder selection', async () => {
			const project = makeProject();
			const { exporter, workflowFinder, workflowExporter } = makeExporter({
				projects: [project],
			});
			workflowFinder.findRootWorkflowIdsInProject.mockResolvedValue(['w1']);
			workflowExporter.export.mockResolvedValue({ entries: [], requirements: emptyRequirements });
			const writer = new CapturingWriter();

			const result = await exporter.export({
				user,
				projectIds: [project.id],
				folderIds: [],
				writer,
				includeTags: true,
				versionPolicy: 'latest',
				includeArchived: false,
			});

			expect(workflowExporter.export).not.toHaveBeenCalled();
			expect(result.entries).toEqual([
				{ id: project.id, name: 'billing', target: 'projects/billing-projectbilling01' },
			]);
			expect(result.workflowEntries).toEqual([]);
			expect(writer.files.map((f) => f.path)).toEqual([
				'projects/billing-projectbilling01/project.json',
			]);
		});
	});
});
