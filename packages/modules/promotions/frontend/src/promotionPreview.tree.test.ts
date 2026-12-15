import { billingPreview, resource } from './__tests__/preview.fixtures';
import { buildSelectionGraph } from './promotionPreview.selection';
import {
	buildPreviewTree,
	cardOrder,
	flattenPreviewTree,
	type PreviewTreeItem,
} from './promotionPreview.tree';

const labels = { shared: 'shared' };
const tree = buildPreviewTree(billingPreview(), labels);

type Outline = string | { [id: string]: Outline[] };
const outline = (items: PreviewTreeItem[]): Outline[] =>
	items.map((item) => (item.children ? { [item.id]: outline(item.children) } : item.id));

describe('promotion preview tree', () => {
	it('should list each project as one flat list sorted by path, then its dependencies by type, and put the rest last', () => {
		expect(outline(tree)).toEqual([
			{
				'section:project:p1': [
					'workflow:w4',
					'folder:f1',
					'workflow:w1',
					'workflow:w2',
					'workflow:w3',
					'credential:c2',
					'credential:c1',
					'dataTable:t1',
				],
			},
			{
				'section:shared': ['workflow:w9', 'variable:global:API_URL', 'tag:g1'],
			},
		]);
	});

	it('should give each row the folders that hold it, and leave out folders without a change', () => {
		const paths = Object.fromEntries(
			flattenPreviewTree(tree).map(({ item }) => [item.id, item.path]),
		);

		expect(paths).toMatchObject({
			'workflow:w4': [],
			'folder:f1': [],
			'workflow:w1': ['Payments'],
			// "Reports" has no change, so it shows only in the path.
			'workflow:w3': ['Reports'],
			'credential:c1': [],
		});
		expect(paths).not.toHaveProperty(['folder:f2']);
	});

	it('should sort by the full path, one folder at a time and not case sensitive', () => {
		const project = resource({ key: 'project:p1', name: 'Ops' });
		const alerts = resource({
			key: 'folder:a',
			name: 'alerts',
			parentKey: 'project:p1',
			change: 'added',
		});
		const daily = resource({ key: 'folder:d', name: 'Daily', parentKey: 'folder:a' });
		const resources = [
			project,
			alerts,
			daily,
			resource({ key: 'workflow:deep', name: 'Digest', parentKey: 'folder:d', change: 'added' }),
			resource({ key: 'workflow:hourly', name: 'Hourly', parentKey: 'folder:a', change: 'added' }),
			resource({ key: 'workflow:top', name: 'Backup', parentKey: 'project:p1', change: 'added' }),
			resource({
				key: 'workflow:after',
				name: 'Alerts report',
				parentKey: 'project:p1',
				change: 'added',
			}),
		];

		const [section] = buildPreviewTree({ resources }, labels);

		expect(section.children?.map(({ id, path }) => [id, path])).toEqual([
			['folder:a', []],
			['workflow:deep', ['alerts', 'Daily']],
			['workflow:hourly', ['alerts']],
			['workflow:after', []],
			['workflow:top', []],
		]);
	});

	it('should order the cards like the tree and give unchanged projects and folders no card', () => {
		const { resources } = buildSelectionGraph(billingPreview(), 'promote');

		expect(cardOrder(tree, resources)).toEqual([
			'workflow:w4',
			'folder:f1',
			'workflow:w1',
			'workflow:w2',
			'workflow:w3',
			'credential:c2',
			'credential:c1',
			'dataTable:t1',
			'workflow:w9',
			'variable:global:API_URL',
			'tag:g1',
		]);
	});

	it('should indent every row of a section one step below its heading', () => {
		expect(flattenPreviewTree(tree).map(({ item, indent }) => [item.id, indent])).toEqual(
			expect.arrayContaining([
				['section:project:p1', 0],
				['folder:f1', 1],
				['workflow:w1', 1],
				['credential:c1', 1],
				['section:shared', 0],
				['tag:g1', 1],
			]),
		);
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

		it('should show the changed project as the first row of its section', () => {
			expect(outline(buildPreviewTree({ resources: [project, crmKey] }, labels))).toEqual([
				{
					'section:project:p1': ['project:p1', 'credential:c1'],
				},
			]);
			expect(outline(buildPreviewTree({ resources: [project, folder] }, labels))).toEqual([
				{ 'section:project:p1': ['project:p1', 'folder:f1'] },
			]);
		});

		it('should give an unchanged project only a section heading', () => {
			const unchanged = { ...project, change: 'unchanged' as const };
			const unchangedFolder = { ...folder, change: 'unchanged' as const };

			expect(
				outline(buildPreviewTree({ resources: [unchanged, unchangedFolder, crmKey] }, labels)),
			).toEqual([{ 'section:project:p1': ['credential:c1'] }]);
			// The section heading names the unchanged project, so it gets no row of its own.
			expect(outline(buildPreviewTree({ resources: [unchanged, folder] }, labels))).toEqual([
				{ 'section:project:p1': ['folder:f1'] },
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
