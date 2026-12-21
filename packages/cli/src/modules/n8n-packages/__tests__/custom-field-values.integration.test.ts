import type { CustomFieldValueResponse } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { CustomFieldsService, CustomFieldValuesService } from '@n8n/backend-module-custom-fields';
import type { Person } from '@n8n/db';
import { UserRepository, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';

import { createMember, createOwner } from '@test-integration/db/users';
import { LicenseMocker } from '@test-integration/license';
import { initNodeTypes } from '@test-integration/utils';

import { CustomFieldImporter } from '../entities/custom-field/custom-field-importer';
import { CustomFieldExporter } from '../entities/custom-field/custom-field.exporter';
import { N8nPackagesService } from '../n8n-packages.service';
import type { ImportPackageRequest } from '../n8n-packages.types';
import { importPackageRequest } from './fixtures/import-request';
import { streamToBuffer } from './utils/tar-support';

process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';

let service: N8nPackagesService;
let fields: CustomFieldsService;
let values: CustomFieldValuesService;
let owner: Person;
let member: Person;

const licenseMocker = new LicenseMocker();

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages', 'custom-fields'], {
		'custom-fields': async () => await import('@n8n/backend-module-custom-fields/module'),
	});
	await testDb.init();
	await initNodeTypes();
	licenseMocker.mockLicenseState(Container.get(LicenseState));
	service = Container.get(N8nPackagesService);
	fields = Container.get(CustomFieldsService);
	values = Container.get(CustomFieldValuesService);
});

afterAll(async () => {
	delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;
	await testDb.terminate();
});

beforeEach(async () => {
	process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';
	await testDb.truncate([
		'WorkflowCustomFieldValue',
		'CustomFieldDefinition',
		'WorkflowEntity',
		'SharedWorkflow',
		'ProjectRelation',
		'Project',
		'User',
	]);
	owner = await createOwner();
	member = await createMember();
	const actor = { id: owner.id };
	await fields.create(
		actor,
		{
			key: 'department',
			label: 'Department',
			type: 'single-select',
			required: true,
			appliesTo: ['workflow'],
			options: ['Finance', 'Sales'],
		},
		{},
	);
	await fields.create(
		actor,
		{
			key: 'region',
			label: 'Region',
			type: 'multi-select',
			required: false,
			appliesTo: ['workflow'],
			options: ['EU', 'US', 'APAC'],
		},
		{},
	);
	await fields.create(
		actor,
		{ key: 'steward', label: 'Steward', type: 'user', required: false, appliesTo: ['workflow'] },
		{},
	);
});

async function exportPackage(workflowIds: string[], includeCustomFieldUserValues?: boolean) {
	const { stream } = await service.exportPackage({
		user: owner,
		workflowIds,
		includeCustomFieldUserValues,
	});
	return await streamToBuffer(stream);
}

async function importPackage(
	params: {
		user: Person;
		projectId: string;
		packageBuffer: Buffer;
	} & Partial<ImportPackageRequest>,
) {
	return await service.importPackage(importPackageRequest(params));
}

/** A workflow with a value for each custom field, in a new source project. */
async function sourceWorkflow() {
	const project = await createTeamProject('Source', owner);
	const workflow = await createWorkflow({ name: 'With custom fields' }, project);
	await values.setFor(
		'workflow',
		workflow.id,
		{
			department: { label: 'Finance' },
			region: [{ label: 'EU' }, { label: 'US' }],
			steward: { id: member.id },
		},
		{},
	);
	return { project, workflow };
}

const toPlain = (value: CustomFieldValueResponse) =>
	value.type === 'multi-select'
		? value.value.map(({ label }) => label)
		: value.type === 'single-select'
			? value.value.label
			: value.value.email;

async function valuesOf(workflowId: string) {
	const map = (await values.getFor('workflow', [workflowId])).get(workflowId) ?? {};
	return Object.fromEntries(Object.entries(map).map(([key, value]) => [key, toPlain(value)]));
}

const deleteDefinition = async (key: string) => {
	const definition = (await fields.list()).find((field) => field.key === key)!;
	await fields.delete({ id: owner.id }, definition.id, {});
};

const createSelectDefinition = async (key: string, options: string[]) =>
	await fields.create(
		{ id: owner.id },
		{ key, label: key, type: 'single-select', required: false, appliesTo: ['workflow'], options },
		{},
	);

/** Adds agent-only definitions until the instance has `total` definitions. */
const fillDefinitions = async (total: number) => {
	for (let index = (await fields.list()).length; index < total; index++) {
		await fields.create(
			{ id: owner.id },
			{
				key: `filler_${index}`,
				label: `Filler ${index}`,
				type: 'user',
				required: false,
				appliesTo: ['agent'],
			},
			{},
		);
	}
};

describe('custom field values in packages', () => {
	it('keeps select, multi-select and user values in a round trip with the user opt-in', async () => {
		const { workflow } = await sourceWorkflow();
		const packageBuffer = await exportPackage([workflow.id], true);
		await Container.get(WorkflowRepository).delete(workflow.id);
		const target = await createTeamProject('Target', owner);

		const result = await importPackage({ user: owner, projectId: target.id, packageBuffer });

		expect(result.customFields).toEqual({ created: [], dropped: [] });
		expect(await valuesOf(result.workflows[0].localId)).toEqual({
			department: 'Finance',
			region: ['EU', 'US'],
			steward: member.email,
		});
	});

	it('does not export user values by default', async () => {
		const { workflow } = await sourceWorkflow();
		const packageBuffer = await exportPackage([workflow.id]);
		await Container.get(WorkflowRepository).delete(workflow.id);
		const target = await createTeamProject('Target', owner);

		const result = await importPackage({ user: owner, projectId: target.id, packageBuffer });

		expect(await valuesOf(result.workflows[0].localId)).toEqual({
			department: 'Finance',
			region: ['EU', 'US'],
		});
	});

	it('creates missing definitions and options when the owner imports', async () => {
		const { workflow } = await sourceWorkflow();
		const packageBuffer = await exportPackage([workflow.id]);
		await Container.get(WorkflowRepository).delete(workflow.id);
		await deleteDefinition('department');
		await deleteDefinition('region');
		const target = await createTeamProject('Target', owner);

		const result = await importPackage({ user: owner, projectId: target.id, packageBuffer });

		expect(result.customFields?.created.toSorted()).toEqual(['department', 'region']);
		expect(result.customFields?.dropped).toEqual([]);
		const byKey = new Map((await fields.list()).map((field) => [field.key, field]));
		// Only the options that the package uses travel.
		expect(byKey.get('region')?.options.map(({ label }) => label)).toEqual(['EU', 'US']);
		expect(byKey.get('department')).toMatchObject({ type: 'single-select', required: true });
		expect(await valuesOf(result.workflows[0].localId)).toEqual({
			department: 'Finance',
			region: ['EU', 'US'],
		});
	});

	it('drops and lists the values of missing definitions when a member imports', async () => {
		const { workflow } = await sourceWorkflow();
		const packageBuffer = await exportPackage([workflow.id]);
		await Container.get(WorkflowRepository).delete(workflow.id);
		await deleteDefinition('department');
		const target = await createTeamProject('Target', owner);
		await linkUserToProject(member, target, 'project:admin');

		const result = await importPackage({ user: member, projectId: target.id, packageBuffer });

		expect(result.customFields).toEqual({
			created: [],
			dropped: [
				{
					kind: 'workflow',
					sourceId: workflow.id,
					key: 'department',
					values: ['Finance'],
					reason: 'missing-definition',
				},
			],
		});
		expect((await fields.list()).map(({ key }) => key)).not.toContain('department');
		expect(await valuesOf(result.workflows[0].localId)).toEqual({ region: ['EU', 'US'] });
	});

	it('drops and lists a user value whose email is unknown on the target', async () => {
		const { workflow } = await sourceWorkflow();
		const packageBuffer = await exportPackage([workflow.id], true);
		await Container.get(WorkflowRepository).delete(workflow.id);
		await Container.get(UserRepository).update(member.id, {
			email: 'renamed@n8n.io',
		} as Partial<Person>);
		const target = await createTeamProject('Target', owner);

		const result = await importPackage({ user: owner, projectId: target.id, packageBuffer });

		expect(result.customFields?.dropped).toEqual([
			{
				kind: 'workflow',
				sourceId: workflow.id,
				key: 'steward',
				values: [member.email],
				reason: 'unknown-user',
			},
		]);
		expect(await valuesOf(result.workflows[0].localId)).toEqual({
			department: 'Finance',
			region: ['EU', 'US'],
		});
	});

	it('keeps the target value of a matched workflow when the import drops every value of a key', async () => {
		const { project, workflow } = await sourceWorkflow();
		const packageBuffer = await exportPackage([workflow.id], true);
		await values.setFor('workflow', workflow.id, { steward: { id: owner.id } }, {});
		await Container.get(UserRepository).update(member.id, {
			email: 'renamed@n8n.io',
		} as Partial<Person>);

		const result = await importPackage({
			user: owner,
			projectId: project.id,
			packageBuffer,
			conflictPolicy: 'new-version',
		});

		expect(result.workflows[0]).toMatchObject({ localId: workflow.id, status: 'updated' });
		expect(result.customFields?.dropped).toEqual([
			expect.objectContaining({ key: 'steward', reason: 'unknown-user' }),
		]);
		expect((await valuesOf(workflow.id)).steward).toBe(owner.email);
	});

	it('replaces the keys in the package and keeps omitted keys under new-version', async () => {
		const { project, workflow } = await sourceWorkflow();
		const packageBuffer = await exportPackage([workflow.id]);
		await fields.create(
			{ id: owner.id },
			{
				key: 'team',
				label: 'Team',
				type: 'single-select',
				required: false,
				appliesTo: ['workflow'],
				options: ['Core'],
			},
			{},
		);
		await values.setFor(
			'workflow',
			workflow.id,
			{ department: { label: 'Sales' }, region: [{ label: 'APAC' }], team: { label: 'Core' } },
			{},
		);

		await importPackage({
			user: owner,
			projectId: project.id,
			packageBuffer,
			conflictPolicy: 'new-version',
		});

		expect(await valuesOf(workflow.id)).toEqual({
			department: 'Finance',
			region: ['EU', 'US'],
			// The package has no "team" or "steward" key, so both stay.
			team: 'Core',
			steward: member.email,
		});
	});

	it('drops the values of a definition that the instance limit blocks', async () => {
		const { workflow } = await sourceWorkflow();
		const packageBuffer = await exportPackage([workflow.id]);
		await Container.get(WorkflowRepository).delete(workflow.id);
		await deleteDefinition('department');
		await fillDefinitions(50);
		const target = await createTeamProject('Target', owner);

		const result = await importPackage({ user: owner, projectId: target.id, packageBuffer });

		expect(result.customFields).toEqual({
			created: [],
			dropped: [expect.objectContaining({ key: 'department', reason: 'definition-limit' })],
		});
		expect(await valuesOf(result.workflows[0].localId)).toEqual({ region: ['EU', 'US'] });
	});

	it('shares the definition limit between the projects of one package', async () => {
		const [first, second] = await Promise.all([
			createTeamProject('First', owner),
			createTeamProject('Second', owner),
		]);
		const [firstWorkflow, secondWorkflow] = await Promise.all([
			createWorkflow({ name: 'First' }, first),
			createWorkflow({ name: 'Second' }, second),
		]);
		await createSelectDefinition('alpha', ['A']);
		await createSelectDefinition('beta', ['B']);
		await values.setFor('workflow', firstWorkflow.id, { alpha: { label: 'A' } }, {});
		await values.setFor('workflow', secondWorkflow.id, { beta: { label: 'B' } }, {});
		const { stream } = await service.exportPackage({
			user: owner,
			projectIds: [first.id, second.id],
		});
		const packageBuffer = await streamToBuffer(stream);
		await deleteDefinition('alpha');
		await deleteDefinition('beta');
		await fillDefinitions(49);

		const result = await service.importPackage(
			importPackageRequest({ user: owner, packageBuffer, conflictPolicy: 'new-version' }),
		);

		expect(result.customFields?.created).toHaveLength(1);
		const [created] = result.customFields!.created;
		const blocked = created === 'alpha' ? 'beta' : 'alpha';
		expect(result.customFields?.dropped).toEqual([
			expect.objectContaining({ key: blocked, reason: 'definition-limit' }),
		]);
		const keys = (await fields.list()).map(({ key }) => key);
		expect(keys).toHaveLength(50);
		expect(keys).toContain(created);
		expect(keys).not.toContain(blocked);
	});

	it('does not clear a target value when the definition types differ', async () => {
		const project = await createTeamProject('Source', owner);
		const workflow = await createWorkflow({ name: 'Without team' }, project);
		await createSelectDefinition('team', ['Core']);
		const packageBuffer = await exportPackage([workflow.id]);
		await deleteDefinition('team');
		await fields.create(
			{ id: owner.id },
			{ key: 'team', label: 'Team', type: 'user', required: false, appliesTo: ['workflow'] },
			{},
		);
		await values.setFor('workflow', workflow.id, { team: { id: member.id } }, {});

		const result = await importPackage({
			user: owner,
			projectId: project.id,
			packageBuffer,
			conflictPolicy: 'new-version',
		});

		expect(result.customFields?.dropped).toEqual([
			{ kind: 'workflow', sourceId: workflow.id, key: 'team', values: [], reason: 'type-mismatch' },
		]);
		expect((await valuesOf(workflow.id)).team).toBe(member.email);
	});

	it('exports a key that has the name of an object property', async () => {
		await createSelectDefinition('constructor', ['One']);
		const { workflow } = await sourceWorkflow();
		const packageBuffer = await exportPackage([workflow.id]);
		await Container.get(WorkflowRepository).delete(workflow.id);
		const target = await createTeamProject('Target', owner);

		const result = await importPackage({ user: owner, projectId: target.id, packageBuffer });

		expect(result.customFields).toEqual({ created: [], dropped: [] });
		expect(await valuesOf(result.workflows[0].localId)).toEqual({
			department: 'Finance',
			region: ['EU', 'US'],
		});
	});

	it('exports multi-select labels in the same order on each instance', async () => {
		const project = await createTeamProject('Source', owner);
		const workflow = await createWorkflow({ name: 'Regions' }, project);
		await values.setFor(
			'workflow',
			workflow.id,
			{ region: [{ label: 'US' }, { label: 'APAC' }] },
			{},
		);

		const { values: exported } = await Container.get(CustomFieldExporter).collect(
			'workflow',
			[workflow.id],
			false,
		);

		expect(exported.get(workflow.id)?.region).toEqual(['APAC', 'US']);
	});

	it('drops and lists option labels that an option cannot hold, and keeps the valid labels', async () => {
		const plan = await Container.get(CustomFieldImporter).plan(
			{ user: owner },
			[],
			[
				{
					kind: 'workflow',
					sourceId: 'source-1',
					customFields: { region: ['EU', '   ', 'x'.repeat(129)], department: [' '] },
				},
			],
		);

		expect(plan.dropped).toEqual([
			{
				kind: 'workflow',
				sourceId: 'source-1',
				key: 'region',
				values: ['   ', 'x'.repeat(129)],
				reason: 'invalid-label',
			},
			{
				kind: 'workflow',
				sourceId: 'source-1',
				key: 'department',
				values: [' '],
				reason: 'invalid-label',
			},
		]);
		expect(plan.options.get('region')).toEqual(['EU']);
		expect(plan.writes).toEqual([
			expect.objectContaining({ key: 'region', input: [{ label: 'EU' }] }),
		]);
	});

	describe('with the feature flag off', () => {
		it('exports no values and no requirements', async () => {
			const { workflow } = await sourceWorkflow();
			process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'false';
			const packageBuffer = await exportPackage([workflow.id], true);
			process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';
			await Container.get(WorkflowRepository).delete(workflow.id);
			const target = await createTeamProject('Target', owner);

			const result = await importPackage({ user: owner, projectId: target.id, packageBuffer });

			expect(result.customFields).toEqual({ created: [], dropped: [] });
			expect(await valuesOf(result.workflows[0].localId)).toEqual({});
		});

		it('ignores the values of a package without an error', async () => {
			const { workflow } = await sourceWorkflow();
			const packageBuffer = await exportPackage([workflow.id], true);
			await Container.get(WorkflowRepository).delete(workflow.id);
			await deleteDefinition('department');
			const target = await createTeamProject('Target', owner);
			process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'false';

			const result = await importPackage({ user: owner, projectId: target.id, packageBuffer });

			expect(result.customFields).toBeUndefined();
			expect(await valuesOf(result.workflows[0].localId)).toEqual({});
			expect((await fields.list()).map(({ key }) => key)).not.toContain('department');
		});
	});
});
