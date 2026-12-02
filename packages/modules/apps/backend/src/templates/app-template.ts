import {
	appBindingsSchema,
	CreateWorkflowDto,
	getWorkflowToolIncompatibilityReason,
	type AppBinding,
} from '@n8n/api-types';
import { UnexpectedError } from '@n8n/errors';

import type { AppTemplateWorkflow } from '../bindings/app-binding-ports';
import { createAppScaffold } from '../scaffold/app-scaffold';
import type { AppFiles } from '../storage/app-version-stores';
import { appTemplateManifestSchema, type AppTemplateManifest } from './app-template.schema';

/**
 * A template is static data. Its workflows name a data table with the placeholder
 * `{{table:<ref>}}`, and the installer swaps in the ID of the table it creates.
 */
export interface AppTemplate {
	manifest: AppTemplateManifest;
	/** The workflow definitions by `ref`. */
	workflows: Record<string, unknown>;
	/** The app source files. They replace the files of the blank scaffold with the same path. */
	files: AppFiles;
}

const TABLE_PLACEHOLDER = /\{\{table:([a-z][a-zA-Z0-9]*)\}\}/g;

const workflowDefinitionSchema = CreateWorkflowDto.schema.pick({
	name: true,
	nodes: true,
	connections: true,
	settings: true,
});

function duplicate(values: string[]): string | undefined {
	return values.find((value, index) => values.indexOf(value) !== index);
}

function parseWorkflow(template: AppTemplate, ref: string): AppTemplateWorkflow {
	const result = workflowDefinitionSchema.safeParse(template.workflows[ref]);
	if (!result.success) {
		throw new UnexpectedError(`Template "${template.manifest.id}": workflow "${ref}" is invalid.`);
	}
	return result.data;
}

function placeholderRefs(workflow: AppTemplateWorkflow): string[] {
	return [...JSON.stringify(workflow).matchAll(TABLE_PLACEHOLDER)].map(([, ref]) => ref);
}

/**
 * Checks a template and returns it. A template is code that ships with n8n, so a
 * mistake here is a bug, not bad user input.
 */
export function validateAppTemplate(template: AppTemplate): AppTemplate {
	const id = template.manifest.id;
	const manifest = appTemplateManifestSchema.safeParse(template.manifest);
	if (!manifest.success) {
		throw new UnexpectedError(`Template "${id}": the manifest is invalid.`, {
			extra: { issues: manifest.error.issues },
		});
	}
	const { dataTables, workflows, bindings } = manifest.data;
	const tableRefs = dataTables.map(({ ref }) => ref);
	const workflowRefs = workflows.map(({ ref }) => ref);

	const repeated =
		duplicate(tableRefs) ??
		duplicate(workflowRefs) ??
		duplicate(bindings.map(({ key }) => key)) ??
		duplicate(dataTables.map(({ name }) => name));
	if (repeated !== undefined) {
		throw new UnexpectedError(`Template "${id}": "${repeated}" is used twice.`);
	}

	for (const binding of bindings) {
		const refs = binding.kind === 'workflow' ? workflowRefs : tableRefs;
		if (!refs.includes(binding.ref)) {
			throw new UnexpectedError(
				`Template "${id}": binding "${binding.key}" points to the unknown ${binding.kind} "${binding.ref}".`,
			);
		}
	}

	for (const ref of workflowRefs) {
		const workflow = parseWorkflow(template, ref);
		const unknownTable = placeholderRefs(workflow).find((table) => !tableRefs.includes(table));
		if (unknownTable !== undefined) {
			throw new UnexpectedError(
				`Template "${id}": workflow "${ref}" uses the unknown table "${unknownTable}".`,
			);
		}
		// The app runtime runs only workflows that agents can also call.
		if (getWorkflowToolIncompatibilityReason(workflow) !== null) {
			throw new UnexpectedError(`Template "${id}": workflow "${ref}" cannot run from an app.`);
		}
	}
	const extra = Object.keys(template.workflows).find((ref) => !workflowRefs.includes(ref));
	if (extra !== undefined) {
		throw new UnexpectedError(`Template "${id}": workflow "${extra}" is not in the manifest.`);
	}
	return template;
}

/** The names of the workflows that an install creates, in manifest order. */
export function listTemplateWorkflowNames(template: AppTemplate): string[] {
	return template.manifest.workflows.map(({ ref }) => parseWorkflow(template, ref).name);
}

/** The workflow with each table placeholder replaced by the ID of the created table. */
export function resolveTemplateWorkflow(
	template: AppTemplate,
	ref: string,
	tableIds: ReadonlyMap<string, string>,
): AppTemplateWorkflow {
	const workflow = parseWorkflow(template, ref);
	const text = JSON.stringify(workflow).replace(TABLE_PLACEHOLDER, (_match, table: string) => {
		const id = tableIds.get(table);
		if (id === undefined) {
			throw new UnexpectedError(`Template "${template.manifest.id}": no ID for table "${table}".`);
		}
		// Escape the ID, because it goes into JSON text.
		return JSON.stringify(id).slice(1, -1);
	});
	return parseWorkflow({ ...template, workflows: { [ref]: JSON.parse(text) } }, ref);
}

/** The bindings of the app, with the IDs of the created resources. */
export function resolveTemplateBindings(
	manifest: AppTemplateManifest,
	tableIds: ReadonlyMap<string, string>,
	workflowIds: ReadonlyMap<string, string>,
): AppBinding[] {
	const bindings = manifest.bindings.map((binding): AppBinding => {
		if (binding.kind === 'workflow') {
			const workflowId = workflowIds.get(binding.ref);
			if (workflowId === undefined) {
				throw new UnexpectedError(
					`Template "${manifest.id}": no ID for workflow "${binding.ref}".`,
				);
			}
			return { key: binding.key, kind: 'workflow', workflowId };
		}
		const dataTableId = tableIds.get(binding.ref);
		if (dataTableId === undefined) {
			throw new UnexpectedError(`Template "${manifest.id}": no ID for table "${binding.ref}".`);
		}
		return {
			key: binding.key,
			kind: 'dataTable',
			dataTableId,
			permissions: binding.permissions,
		};
	});
	return appBindingsSchema.parse(bindings);
}

/** The first version of the app: the blank scaffold with the files of the template on top. */
export function createTemplateFiles(template: AppTemplate): AppFiles {
	return new Map([...createAppScaffold(), ...template.files]);
}
