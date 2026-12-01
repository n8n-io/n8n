import { UnexpectedError } from '@n8n/errors';

import { checkBuildSource } from '../../scaffold/app-scaffold';
import { approvalPortal } from '../approval-portal';
import {
	createTemplateFiles,
	resolveTemplateBindings,
	resolveTemplateWorkflow,
	validateAppTemplate,
	type AppTemplate,
} from '../app-template';
import { APP_TEMPLATES, findAppTemplate } from '../index';

const tableIds = new Map([['requests', 'table-1']]);
const workflowIds = new Map([
	['submitRequest', 'wf-submit'],
	['decideRequest', 'wf-decide'],
]);

function withManifest(changes: Partial<AppTemplate['manifest']>): AppTemplate {
	return { ...approvalPortal, manifest: { ...approvalPortal.manifest, ...changes } };
}

describe('app templates', () => {
	it('registers the approval portal', () => {
		expect(APP_TEMPLATES.map(({ manifest }) => manifest.id)).toEqual(['approval-portal']);
		expect(findAppTemplate('approval-portal')).toBe(approvalPortal);
		expect(findAppTemplate('missing')).toBeUndefined();
	});

	it('gives every template unique ids', () => {
		const ids = APP_TEMPLATES.map(({ manifest }) => manifest.id);
		expect(new Set(ids).size).toBe(ids.length);
	});
});

describe('createTemplateFiles', () => {
	it('keeps the scaffold package files and replaces the app source', () => {
		const files = createTemplateFiles(approvalPortal);
		expect(files.get('src/App.vue')?.toString()).toContain('Approval portal');
		expect(files.has('src/main.js')).toBe(true);
		expect(files.has('package-lock.json')).toBe(true);
	});

	it('passes the build source check', () => {
		expect(() => checkBuildSource(createTemplateFiles(approvalPortal))).not.toThrow();
	});

	it('uses only bindings that the manifest declares', () => {
		const source = approvalPortal.files.get('src/App.vue')?.toString() ?? '';
		const used = [...source.matchAll(/n8n\.(?:tables|workflows)\.([A-Za-z0-9]+)/g)].map(
			([, key]) => key,
		);
		const keys = approvalPortal.manifest.bindings.map(({ key }) => key);
		expect(used.length).toBeGreaterThan(0);
		for (const key of used) expect(keys).toContain(key);
	});
});

describe('resolveTemplateWorkflow', () => {
	it.each(['submitRequest', 'decideRequest'])('puts the table ID into %s', (ref) => {
		const workflow = resolveTemplateWorkflow(approvalPortal, ref, tableIds);
		const text = JSON.stringify(workflow);
		expect(text).toContain('"value":"table-1"');
		expect(text).not.toContain('{{table:');
	});

	it('does not change the template', () => {
		resolveTemplateWorkflow(approvalPortal, 'submitRequest', tableIds);
		expect(JSON.stringify(approvalPortal.workflows)).toContain('{{table:requests}}');
	});

	it('fails when a table has no ID', () => {
		expect(() => resolveTemplateWorkflow(approvalPortal, 'submitRequest', new Map())).toThrow(
			UnexpectedError,
		);
	});
});

describe('resolveTemplateBindings', () => {
	it('swaps refs for the IDs of the created resources', () => {
		expect(resolveTemplateBindings(approvalPortal.manifest, tableIds, workflowIds)).toEqual([
			{ key: 'requests', kind: 'dataTable', dataTableId: 'table-1', permissions: ['read'] },
			{ key: 'submitRequest', kind: 'workflow', workflowId: 'wf-submit' },
			{ key: 'decideRequest', kind: 'workflow', workflowId: 'wf-decide' },
		]);
	});

	it('fails when a workflow has no ID', () => {
		expect(() => resolveTemplateBindings(approvalPortal.manifest, tableIds, new Map())).toThrow(
			UnexpectedError,
		);
	});
});

describe('validateAppTemplate', () => {
	it('accepts the approval portal', () => {
		expect(validateAppTemplate(approvalPortal)).toBe(approvalPortal);
	});

	it('refuses a binding to an unknown table', () => {
		const template = withManifest({
			bindings: [{ key: 'tasks', kind: 'dataTable', ref: 'missing', permissions: ['read'] }],
		});
		expect(() => validateAppTemplate(template)).toThrow(/unknown dataTable "missing"/);
	});

	it('refuses a repeated binding key', () => {
		const [first] = approvalPortal.manifest.bindings;
		expect(() => validateAppTemplate(withManifest({ bindings: [first, first] }))).toThrow(
			/used twice/,
		);
	});

	it('refuses a manifest with an invalid field', () => {
		expect(() => validateAppTemplate(withManifest({ defaultNamespace: 'Not Valid' }))).toThrow(
			/manifest is invalid/,
		);
	});

	it('refuses a workflow that uses an undeclared table', () => {
		const template = withManifest({
			dataTables: [],
			bindings: approvalPortal.manifest.bindings.filter(({ kind }) => kind === 'workflow'),
		});
		expect(() => validateAppTemplate(template)).toThrow(/unknown table "requests"/);
	});

	it('refuses a workflow that an app cannot run', () => {
		const template: AppTemplate = {
			...approvalPortal,
			workflows: {
				...approvalPortal.workflows,
				submitRequest: { name: 'No trigger', nodes: [], connections: {} },
			},
		};
		expect(() => validateAppTemplate(template)).toThrow(/cannot run from an app/);
	});

	it('refuses a workflow that the manifest does not list', () => {
		const template: AppTemplate = {
			...approvalPortal,
			workflows: { ...approvalPortal.workflows, extra: { name: 'x', nodes: [], connections: {} } },
		};
		expect(() => validateAppTemplate(template)).toThrow(/not in the manifest/);
	});
});
