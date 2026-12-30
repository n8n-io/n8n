import {
	deletedWorkflowWarning,
	notOnBranchCredential,
	notOnBranchDataTable,
	otherProjectCredential,
	outsideAccessWorkflow,
	personalCredential,
} from './__tests__/missingDependencies.fixtures';
import { billingPreview, resource } from './__tests__/preview.fixtures';
import { buildSelectionGraph } from './promotionPreview.selection';
import { buildPreviewTree, cardOrder, type PreviewTreeItem } from './promotionPreview.tree';

const labels = {
	workflows: 'workflows',
	workflowDependencies: 'Workflows used from other projects',
	otherProjects: 'Other projects',
	group: (id: string) => id,
};
const tree = buildPreviewTree(billingPreview(), labels);

type Outline = string | { [id: string]: Outline[] };
const outline = (items: PreviewTreeItem[]): Outline[] =>
	items.map((item) => (item.children ? { [item.id]: outline(item.children) } : item.id));

describe('promotion preview tree', () => {
	it('should add a locked row, last in its group, for a credential that a Promote cannot carry', () => {
		const locked = buildPreviewTree(billingPreview(), labels, [
			personalCredential,
			otherProjectCredential,
		]);

		const group = locked.find((item) => item.id === 'group:credential');
		expect(group?.children?.map((item) => item.id)).toEqual([
			'credential:c2',
			'credential:c1',
			'locked:credential:c7',
			'locked:credential:c8',
		]);
		expect(group?.children?.slice(0, 2).every((item) => !item.locked)).toBe(true);
		expect(group?.children?.[2].locked).toMatchObject({ group: 'other-project', accessible: true });
		expect(group?.children?.[3].locked).toMatchObject({ group: 'personal', accessible: true });
		// A locked row is not a resource, so the selection of the group does not count it.
		expect(group?.memberKeys).toEqual(['credential:c1', 'credential:c2']);
	});

	it('should add one locked row, last in its group, for a data table that the branch does not hold', () => {
		const locked = buildPreviewTree(billingPreview(), labels, [
			notOnBranchDataTable,
			// The check has one entry for each reason, and the tree has one row for each dependency.
			notOnBranchCredential,
			{ ...notOnBranchCredential, reason: 'not-shared' },
		]);
		const rowsOf = (id: string) =>
			locked.find((item) => item.id === id)?.children?.map((item) => item.id);

		expect(rowsOf('group:dataTable')).toEqual(['dataTable:t1', 'locked:dataTable:dt9']);
		expect(rowsOf('group:credential')).toEqual([
			'credential:c2',
			'credential:c1',
			'locked:credential:c9',
		]);
	});

	it('should lock a workflow of another project, under its project or under "Other projects"', () => {
		const named = { id: 'p7', name: 'Finance' };
		const withProjects = buildPreviewTree(
			billingPreview(),
			{ ...labels, otherProjects: 'Other projects' },
			[
				{
					...outsideAccessWorkflow,
					id: 'w20',
					name: 'Close ledger',
					group: 'other-project',
					accessible: true,
					project: named,
				},
				{ ...outsideAccessWorkflow, id: 'w21', name: 'Audit log' },
				{ ...outsideAccessWorkflow, id: 'w9', name: 'Normalize contact data' },
			],
		);

		const section = withProjects.find((item) => item.id === 'section:workflowDependencies');
		const rows = section?.children;
		expect(rows?.map((row) => [row.id, row.label, row.children?.map((child) => child.id)])).toEqual(
			[
				['locked-project:p7', 'Finance', ['locked:workflow:w20']],
				['locked-project:other', 'Other projects', ['locked:workflow:w21', 'workflow:w9']],
			],
		);
		expect(rows?.map((row) => row.plain)).toEqual(['project', 'otherProjects']);
		expect(rows?.every((row) => row.outside && row.children?.every((child) => child.outside))).toBe(
			true,
		);
		expect(rows?.[0].children?.[0].locked).toMatchObject({
			group: 'other-project',
			accessible: true,
		});
		expect(rows?.[1].children?.[1].locked).toMatchObject({
			group: 'outside-access',
			accessible: false,
		});
	});

	it('should not show a deleted sub-workflow as a workflow of another project', () => {
		const withDeleted = buildPreviewTree(
			billingPreview(),
			labels,
			[],
			[{ ...deletedWorkflowWarning, id: 'w9' }],
		);

		expect(withDeleted.find((item) => item.id === 'section:workflowDependencies')).toBeUndefined();
		expect(outline(withDeleted)).not.toContainEqual(expect.stringContaining('workflow:w9'));
	});

	it('should place a sub-workflow that the branch holds under its project, without a lock', () => {
		const preview = billingPreview();
		const named = {
			...preview,
			resources: preview.resources.map((entry) =>
				entry.key === 'workflow:w9'
					? { ...entry, ownerProject: { id: 'p7', name: 'Finance' } }
					: entry,
			),
		};

		const withProject = buildPreviewTree(named, labels);

		const section = withProject.find((item) => item.id === 'section:workflowDependencies');
		expect(section).toMatchObject({ label: 'Workflows used from other projects', kind: 'section' });
		expect(section?.memberKeys).toBeUndefined();
		const row = section?.children?.[0];
		expect(row).toMatchObject({ id: 'locked-project:p7', label: 'Finance', plain: 'project' });
		expect(row?.children?.map((child) => child.id)).toEqual(['workflow:w9']);
		expect(row?.children?.[0].locked).toBeUndefined();
		// The workflows of the project do not include it.
		const workflows = withProject.find((item) => item.id === 'section:workflows');
		expect(workflows?.children?.map((item) => item.id)).toEqual(['project:p1']);
	});

	it('should show a sub-workflow that the branch holds next to the missing ones', () => {
		const preview = billingPreview();
		const named = {
			...preview,
			resources: [
				...preview.resources.map((entry) =>
					entry.key === 'workflow:w9'
						? { ...entry, ownerProject: { id: 'p7', name: 'Finance' } }
						: entry,
				),
				resource({ key: 'workflow:w10', name: 'Close ledger', selectable: false }),
			],
		};

		const both = buildPreviewTree(named, labels, [
			{
				...outsideAccessWorkflow,
				id: 'w10',
				name: 'Close ledger',
				group: 'other-project',
				accessible: true,
				project: { id: 'p7', name: 'Finance' },
			},
		]);

		const row = both.find((item) => item.id === 'section:workflowDependencies')?.children?.[0];
		expect(row?.children?.map((child) => [child.id, child.locked?.group])).toEqual([
			['workflow:w10', 'other-project'],
			['workflow:w9', undefined],
		]);

		const missing = buildPreviewTree(
			named,
			labels,
			[
				{
					...outsideAccessWorkflow,
					id: 'w10',
					name: 'Close ledger',
					group: 'other-project',
					accessible: true,
					project: { id: 'p7', name: 'Finance' },
				},
			],
			[],
			{ missingOnly: true },
		);
		const missingRow = missing.find((item) => item.id === 'section:workflowDependencies')
			?.children?.[0];
		expect(missingRow?.children?.map((child) => child.id)).toEqual(['workflow:w10']);
	});

	it('should leave out the section when every workflow of another project is on the branch, when asked', () => {
		const preview = billingPreview();
		const named = {
			...preview,
			resources: preview.resources.map((entry) =>
				entry.key === 'workflow:w9'
					? { ...entry, ownerProject: { id: 'p7', name: 'Finance' } }
					: entry,
			),
		};

		const missing = buildPreviewTree(named, labels, [], [], { missingOnly: true });

		expect(missing.some((item) => item.id === 'section:workflowDependencies')).toBe(false);
		// The workflow does not move back to the workflows of the project.
		const workflows = missing.find((item) => item.id === 'section:workflows');
		expect(workflows?.children?.map((item) => item.id)).toEqual(['project:p1']);
	});

	it('should place a sub-workflow of the personal project of the user under its own row', () => {
		const preview = billingPreview();
		const own = {
			...preview,
			resources: preview.resources.map((entry) =>
				entry.key === 'workflow:w9' ? { ...entry, ownPersonalProject: true } : entry,
			),
		};
		const personal = {
			...outsideAccessWorkflow,
			id: 'w9',
			name: 'Normalize contact data',
			group: 'personal' as const,
			reason: 'personal-project' as const,
			accessible: true,
		};

		const withOwn = buildPreviewTree(
			own,
			{ ...labels, ownPersonalProject: 'Your personal project' },
			[personal],
		);
		const rows = withOwn.find((item) => item.id === 'section:workflowDependencies')?.children;

		expect(rows?.map((row) => [row.id, row.label, row.plain])).toEqual([
			['locked-project:own-personal', 'Your personal project', 'ownPersonalProject'],
		]);
		expect(rows?.[0].children?.[0]).toMatchObject({
			id: 'workflow:w9',
			locked: { group: 'personal' },
		});
		// Without the label, the row stays with the other projects.
		const fallback = buildPreviewTree(own, labels, [personal]);
		expect(
			fallback.find((item) => item.id === 'section:workflowDependencies')?.children?.at(-1)?.id,
		).toBe('locked-project:other');
	});

	it('should place a sub-workflow of a project that the preview does not name under "Other projects", without a lock', () => {
		const rows = tree.find((item) => item.id === 'section:workflowDependencies')?.children;

		expect(rows?.map((row) => [row.id, row.children?.map((child) => child.id)])).toEqual([
			['locked-project:other', ['workflow:w9']],
		]);
		expect(rows?.[0].children?.[0].locked).toBeUndefined();
	});

	it('should not lock a credential that the project owns, also when the check lists it', () => {
		// The check lists "c1", which the preview already has as a resource of the project.
		const withOwned = buildPreviewTree(billingPreview(), labels, [
			{ ...otherProjectCredential, id: 'c1' },
		]);
		const group = withOwned.find((item) => item.id === 'group:credential');

		expect(group?.children?.map((item) => item.id)).toEqual(['credential:c2', 'credential:c1']);
		expect(group?.children?.every((item) => !item.locked)).toBe(true);
	});

	it('should place workflows in their project and folders, and each dependency once under its type', () => {
		expect(outline(tree)).toEqual([
			{
				'section:workflows': [
					{
						'project:p1': [
							{ 'folder:f1': ['workflow:w1', 'workflow:w2'] },
							{ 'folder:f2': ['workflow:w3'] },
							'workflow:w4',
						],
					},
				],
			},
			{ 'section:workflowDependencies': [{ 'locked-project:other': ['workflow:w9'] }] },
			{ 'group:credential': ['credential:c2', 'credential:c1'] },
			{ 'group:variable': ['variable:global:API_URL'] },
			{ 'group:dataTable': ['dataTable:t1'] },
			{ 'group:tag': ['tag:g1'] },
		]);
	});

	it('should order the cards like the tree and give unchanged projects and folders no card', () => {
		const { resources } = buildSelectionGraph(billingPreview(), 'promote');

		expect(cardOrder(tree, resources)).toEqual([
			'folder:f1',
			'workflow:w1',
			'workflow:w2',
			'workflow:w3',
			'workflow:w4',
			'workflow:w9',
			'credential:c2',
			'credential:c1',
			'variable:global:API_URL',
			'dataTable:t1',
			'tag:g1',
		]);
	});

	describe('a project without workflows', () => {
		const project = resource({ key: 'project:p1', name: 'Platform', change: 'modified' });
		const folder = resource({
			key: 'folder:f1',
			name: 'Shared',
			parentKey: 'project:p1',
			change: 'modified',
		});
		const crmKey = resource({
			key: 'credential:c1',
			name: 'CRM key',
			parentKey: 'project:p1',
			change: 'added',
			selectable: true,
		});

		it('should show the project as its own row and not under "Workflows"', () => {
			expect(outline(buildPreviewTree({ resources: [project, crmKey] }, labels))).toEqual([
				'project:p1',
				{ 'group:credential': ['credential:c1'] },
			]);
		});

		it('should keep the folders below the project row', () => {
			expect(outline(buildPreviewTree({ resources: [project, folder] }, labels))).toEqual([
				{ 'project:p1': ['folder:f1'] },
			]);
		});

		it('should leave out an unchanged project that holds nothing to show', () => {
			const unchanged = { ...project, change: 'unchanged' as const };
			const unchangedFolder = { ...folder, change: 'unchanged' as const };

			expect(
				outline(buildPreviewTree({ resources: [unchanged, unchangedFolder, crmKey] }, labels)),
			).toEqual([{ 'group:credential': ['credential:c1'] }]);
			// A changed folder keeps its unchanged project as the parent row.
			expect(outline(buildPreviewTree({ resources: [unchanged, folder] }, labels))).toEqual([
				{ 'project:p1': ['folder:f1'] },
			]);
		});

		it('should list the project row first in the cards when the project has a change', () => {
			const preview = { ...billingPreview(), resources: [project, crmKey] };
			const { resources } = buildSelectionGraph(preview, 'promote');

			expect(cardOrder(buildPreviewTree(preview, labels), resources)).toEqual([
				'project:p1',
				'credential:c1',
			]);
		});
	});
});
