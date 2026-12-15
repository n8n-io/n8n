import { entityFilePath } from '@/modules/n8n-packages/io/manifest-entry';
import { FORMAT_VERSION } from '@/modules/n8n-packages/spec/constants';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';

import { PACKAGE_SUBFOLDER } from '../constants';
import { buildPreview, type PreviewSide } from '../promotion-preview';

const PROJECT = { id: 'P', name: 'Platform', target: 'projects/platform-P' };
const WORKFLOW_TARGET = `${PROJECT.target}/workflows/sync-wf`;
// The path of the table in the export. A project Promote exports only its own project, so the
// export puts a table of another project at the top level. The base side, like the slice, has no
// file for the table: the branch holds it in the folder of the other project.
const TABLE_TARGET = 'data-tables/invoices-T';

/** The project with workflow `wf`, which uses table `T`. The base side has no file for the table. */
function side({ workflowBlob, withTable }: { workflowBlob: string; withTable: boolean }) {
	const manifest: PackageManifest = {
		packageFormatVersion: FORMAT_VERSION,
		sourceN8nVersion: '2.0.0',
		sourceId: 'source',
		projects: [PROJECT],
		workflows: [{ id: 'wf', name: 'Sync', target: WORKFLOW_TARGET, isArchived: false }],
		dataTables: withTable ? [{ id: 'T', name: 'Invoices', target: TABLE_TARGET }] : [],
		requirements: {
			dataTables: [{ id: 'T', name: 'Invoices', usedBy: [{ kind: 'workflow', id: 'wf' }] }],
		},
	};
	const blobByPath = new Map([
		[`${PACKAGE_SUBFOLDER}/${entityFilePath('workflows', WORKFLOW_TARGET)}`, workflowBlob],
		...(withTable
			? [[`${PACKAGE_SUBFOLDER}/${entityFilePath('dataTables', TABLE_TARGET)}`, 'table'] as const]
			: []),
	]);
	return { manifest, blobByPath } satisfies PreviewSide;
}

const preview = (workflowBlob: string, keptElsewhere?: ReadonlySet<string>) =>
	buildPreview({
		operation: { direction: 'promote', planned: null, keptElsewhere },
		projectIds: [PROJECT.id],
		base: side({ workflowBlob: 'wf-1', withTable: false }),
		desired: side({ workflowBlob, withTable: true }),
	});

const changes = (resources: Array<{ key: string; change: string }>) =>
	Object.fromEntries(resources.map(({ key, change }) => [key, change]));

describe('data tables in the Promote preview', () => {
	it('lists a table that the branch lacks as added, with the workflow that carries it', () => {
		const { resources } = preview('wf-1');

		expect(changes(resources)).toEqual({
			'project:P': 'unchanged',
			'workflow:wf': 'unchanged',
			'dataTable:T': 'added',
		});
	});

	it('lists nothing when the branch keeps the table in the folder of another project', () => {
		const { resources } = preview('wf-1', new Set(['dataTable:T']));

		expect(resources).toEqual([]);
	});

	it('shows a table that the branch keeps elsewhere as unchanged next to a changed workflow', () => {
		const { resources } = preview('wf-2', new Set(['dataTable:T']));

		expect(changes(resources)).toEqual({
			'project:P': 'unchanged',
			'workflow:wf': 'modified',
			'dataTable:T': 'unchanged',
		});
	});
});
