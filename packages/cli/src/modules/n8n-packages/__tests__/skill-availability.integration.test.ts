import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { InstanceWriteAccessService, TelemetryProxy } from '@n8n/backend-services';
import { createTeamProject, mockInstance, testDb, testModules } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';

import { CredentialTypes } from '@/credential-types';
import { AgentUpdateBroadcaster } from '@/modules/agents/agent-update-broadcaster';
import { registerSkillUsage } from '@/modules/agents/register-skill-usage';
import { packagedModules } from '@/modules/modules.manifest';
import { SkillService, type SkillAvailability, type SkillTarget } from '@n8n/backend-module-skills';
import {
	createSkill,
	deleteAllSkills,
	findLatestSkillVersion,
	findSkillAvailability,
} from '@n8n/backend-module-skills/testing';
import { createOwner } from '@test-integration/db/users';
import { LicenseMocker } from '@test-integration/license';

import { importPackageRequest } from './fixtures/import-request';
import { streamToBuffer } from './utils/tar-support';
import { N8nPackageParser } from '../engine/n8n-package-parser';
import { TarPackageReader } from '../io/tar/tar-package-reader';
import { PackageImportConfig } from '../n8n-packages.config';
import { N8nPackagesService } from '../n8n-packages.service';
import type { ImportConflictPolicy } from '../n8n-packages.types';

mockInstance(TelemetryProxy);
mockInstance(AgentUpdateBroadcaster);
mockInstance(CredentialTypes).recognizes.mockReturnValue(true);
const license = new LicenseMocker();
let owner: User;
let project: Project;
let service: N8nPackagesService;
const content = {
	name: 'Writing guide',
	description: 'Write clear text.',
	instructions: 'Use short sentences.',
};
const on = { availableToAssistant: true, availableToMCP: true };
const off = { availableToAssistant: false, availableToMCP: false };

beforeAll(async () => {
	await testModules.loadModules(['skills', 'agents', 'n8n-packages'], packagedModules);
	await testDb.init();
	registerSkillUsage();
	license.mockLicenseState(Container.get(LicenseState));
	owner = await createOwner();
	project = await createTeamProject('Skills', owner);
	service = Container.get(N8nPackagesService);
}, 60_000);

beforeEach(async () => {
	process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS = 'true';
	Container.get(ModuleRegistry).settings.set('agents', { enabled: true });
	Container.get(InstanceWriteAccessService).setReadOnly(false);
	await deleteAllSkills();
});

afterAll(async () => {
	delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;
	Container.get(InstanceWriteAccessService).setReadOnly(false);
	await testDb.terminate();
});

async function setAvailability(id: string, target: SkillTarget, availability: SkillAvailability) {
	const skills = Container.get(SkillService);
	await skills.setAssistantAvailability(id, availability.availableToAssistant, target);
	await skills.setMcpAvailability(id, availability.availableToMCP, target);
}

async function skillWith(
	availability: SkillAvailability,
	scope: 'project' | 'instance' = 'project',
) {
	const target = { projectId: scope === 'project' ? project.id : null };
	const { id } = await createSkill({
		projectId: target.projectId,
		createdById: owner.id,
		content,
	});
	await setAvailability(id, target, availability);
	return { id, target };
}

async function exportSkill(id: string) {
	const exported = await service.exportPackage({
		user: owner,
		skillIds: [id],
	});
	return await streamToBuffer(exported.stream);
}

async function readPackage(packageBuffer: Buffer) {
	const reader = new TarPackageReader(packageBuffer, new PackageImportConfig());
	const parser = Container.get(N8nPackageParser);
	const manifest = await parser.getManifest(reader);
	return { manifest, skills: await parser.getSkills(reader, manifest) };
}

async function importSkill(
	packageBuffer: Buffer,
	conflictPolicy: ImportConflictPolicy = 'new-version',
	scope: 'project' | 'instance' = 'project',
) {
	return await service.importPackage(
		importPackageRequest({
			user: owner,
			projectId: project.id,
			conflictPolicy,
			packageBuffer,
			skillParentPolicy: scope === 'instance' ? 'global' : 'project',
		}),
	);
}

it('writes both switches in the selected Skill metadata', async () => {
	const { id } = await skillWith({ availableToAssistant: true, availableToMCP: false });

	const withAvailability = await readPackage(await exportSkill(id));
	expect(withAvailability.manifest).toMatchObject({
		packageFormatVersion: '1',
		selectedSkillIds: [id],
	});
	expect(withAvailability.skills[0]).toMatchObject({
		id,
		availableToAssistant: true,
		availableToMCP: false,
		snapshots: [expect.objectContaining({ skill: expect.objectContaining(content) })],
	});
});

it.each(['project', 'instance'] as const)(
	'transfers both availability switches without an export option (%s scope)',
	async (scope) => {
		const { id } = await skillWith({ availableToAssistant: false, availableToMCP: true }, scope);
		const packageBuffer = await exportSkill(id);
		await deleteAllSkills();

		const result = await importSkill(packageBuffer, 'new-version', scope);

		expect(result.counts.skills).toMatchObject({ created: 1 });
		expect(await findSkillAvailability(id)).toEqual({
			availableToAssistant: false,
			availableToMCP: true,
		});
	},
);

it.each([
	{ scope: 'project', source: on, destination: off },
	{ scope: 'project', source: off, destination: on },
	{ scope: 'instance', source: on, destination: off },
	{ scope: 'instance', source: off, destination: on },
] as const)(
	'updates only the switches of a $scope Skill ($source.availableToMCP)',
	async ({ scope, source, destination }) => {
		const { id, target } = await skillWith(source, scope);
		const packageBuffer = await exportSkill(id);
		await setAvailability(id, target, destination);

		const result = await importSkill(packageBuffer, 'new-version', scope);

		expect(result.counts.skills).toMatchObject({ created: 0, updated: 1 });
		expect(await findSkillAvailability(id)).toEqual(source);
		expect(await findLatestSkillVersion(id)).toMatchObject({ version: 1 });
		const repeated = await importSkill(packageBuffer, 'new-version', scope);
		expect(repeated.counts.skills).toMatchObject({ updated: 0, unchanged: 1 });
	},
);

it('previews and applies switch changes only for the selected Skill', async () => {
	const { id, target } = await skillWith(off);
	const other = await createSkill({
		projectId: project.id,
		createdById: owner.id,
		content: { ...content, name: 'Other guide' },
	});
	const exported = await service.exportPackage({
		user: owner,
		projectIds: [project.id],
		includeSkills: true,
	});
	const packageBuffer = await streamToBuffer(exported.stream);
	await setAvailability(id, target, on);
	await setAvailability(other.id, target, on);

	const plan = await service.planPackageSelection(
		importPackageRequest({ user: owner, packageBuffer, conflictPolicy: 'new-version' }),
		new TarPackageReader(packageBuffer, new PackageImportConfig()),
		{ selectedProjectId: project.id, selectedWorkflowIds: [], selectedSkillIds: [id] },
		'check',
	);
	expect(plan.issues).toEqual([]);
	expect(plan.skillPlan?.outcomes).toEqual([
		expect.objectContaining({ skillId: id, status: 'updated' }),
	]);
	expect(await findSkillAvailability(id)).toEqual(on);

	await service.applyPackagePlan(plan);
	expect(await findSkillAvailability(id)).toEqual(off);
	expect(await findSkillAvailability(other.id)).toEqual(on);
});

it('keeps the destination switches with the skip policy', async () => {
	const { id, target } = await skillWith(on);
	const packageBuffer = await exportSkill(id);
	await setAvailability(id, target, off);

	const result = await importSkill(packageBuffer, 'skip');

	expect(result.counts.skills).toMatchObject({ updated: 0, unchanged: 1 });
	expect(await findSkillAvailability(id)).toEqual(off);
});

it('refuses a switch change with the fail policy', async () => {
	const { id, target } = await skillWith(on);
	const packageBuffer = await exportSkill(id);
	await setAvailability(id, target, off);

	await expect(importSkill(packageBuffer, 'fail')).rejects.toMatchObject({
		meta: {
			issues: [
				expect.objectContaining({
					type: 'skill-conflict',
					message: 'Choose which Skill availability to keep.',
				}),
			],
		},
	});
	expect(await findSkillAvailability(id)).toEqual(off);
});

it('refuses a switch change on a protected instance', async () => {
	const { id, target } = await skillWith(on);
	const packageBuffer = await exportSkill(id);
	await setAvailability(id, target, off);
	Container.get(InstanceWriteAccessService).setReadOnly(true);

	await expect(importSkill(packageBuffer)).rejects.toMatchObject({
		meta: {
			issues: [
				expect.objectContaining({
					type: 'skill-conflict',
					message: 'Cannot modify Skills on a protected instance.',
				}),
			],
		},
	});
	Container.get(InstanceWriteAccessService).setReadOnly(false);
	expect(await findSkillAvailability(id)).toEqual(off);
});

describe('while the preview flag is off', () => {
	it('exports the Skill without switches', async () => {
		const { id } = await skillWith(on);
		delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;

		const plain = await readPackage(await exportSkill(id));
		expect(plain.manifest.packageFormatVersion).toBe('1');
		expect(plain.skills[0]).not.toHaveProperty('availableToAssistant');
		expect(plain.skills[0]).not.toHaveProperty('availableToMCP');
	});

	it('refuses a package with Skill availability', async () => {
		const { id, target } = await skillWith(on);
		const packageBuffer = await exportSkill(id);
		await setAvailability(id, target, off);
		delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;

		await expect(importSkill(packageBuffer)).rejects.toMatchObject({
			meta: {
				issues: [
					expect.objectContaining({
						type: 'skill-conflict',
						message: 'This instance cannot import Skill availability.',
					}),
				],
			},
		});
		expect(await findSkillAvailability(id)).toEqual(off);
	});
});
