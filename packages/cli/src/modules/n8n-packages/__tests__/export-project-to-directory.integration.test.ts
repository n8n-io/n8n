import { EventService } from '@n8n/backend-services';
import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createOwner } from '@test-integration/db/users';

import { N8nPackagesService } from '../n8n-packages.service';

let service: N8nPackagesService;
let owner: User;
let targetDir: string;

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
	service = Container.get(N8nPackagesService);
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate([
		'Folder',
		'WorkflowEntity',
		'SharedWorkflow',
		'ProjectRelation',
		'Project',
	]);
	owner = await createOwner();
	targetDir = await mkdtemp(path.join(tmpdir(), 'n8n-export-dir-'));
});

afterEach(async () => {
	await rm(targetDir, { recursive: true, force: true });
});

async function readJson(...segments: string[]) {
	return JSON.parse(await readFile(path.join(targetDir, ...segments), 'utf-8'));
}

describe('exportPackageToDirectory', () => {
	it('writes the unzipped package straight into the target directory', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		await createWorkflow({ name: 'WF One', nodes: [], connections: {} }, project);

		const result = await service.exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir },
		);

		// A promotion directory export writes no manifest; the package is the entity files.
		await expect(readFile(path.join(targetDir, 'manifest.json'), 'utf-8')).rejects.toThrow();
		expect(await readJson(`projects/alpha-project-${project.id}/project.json`)).toEqual({
			id: project.id,
			name: 'Alpha Project',
		});
		expect(result.counts.workflows).toBe(1);
	});

	it('writes multiple projects into one combined package', async () => {
		const alpha = await createTeamProject('Alpha Project', owner);
		const beta = await createTeamProject('Beta Project', owner);
		await createWorkflow({ name: 'Alpha Workflow', nodes: [], connections: {} }, alpha);
		await createWorkflow({ name: 'Beta Workflow', nodes: [], connections: {} }, beta);

		const result = await service.exportPackageToDirectory(
			{ user: owner, projectIds: [alpha.id, beta.id] },
			{ targetDir },
		);

		expect(await readJson(`projects/alpha-project-${alpha.id}/project.json`)).toMatchObject({
			id: alpha.id,
			name: 'Alpha Project',
		});
		expect(await readJson(`projects/beta-project-${beta.id}/project.json`)).toMatchObject({
			id: beta.id,
			name: 'Beta Project',
		});
		const entries = await readdir(targetDir);
		expect(entries).toContain('projects');
		expect(entries).not.toContain('manifest.json');
		expect(result.counts.workflows).toBe(2);
	});

	it('does not emit the user package-export event', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

		await service.exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir },
		);

		expect(emitSpy).not.toHaveBeenCalledWith('n8n-package-exported', expect.anything());
		emitSpy.mockRestore();
	});
});
