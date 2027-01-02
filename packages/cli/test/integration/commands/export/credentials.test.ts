import { createTeamProject, mockInstance, testDb } from '@n8n/backend-test-utils';
import type { Project } from '@n8n/db';
import { CredentialsEntity, CredentialsRepository } from '@n8n/db';
import type { PolicyViolation } from '@n8n/decorators';
import { Container } from '@n8n/di';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { MockInstance } from 'vitest';

import { ExportCredentialsCommand } from '@/commands/export/credentials';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { setupTestCommand } from '@test-integration/utils/test-command';

import { createCredentials, encryptCredentialData } from '../../shared/db/credentials';

mockInstance(LoadNodesAndCredentials);

const command = setupTestCommand(ExportCredentialsCommand);

let testOutputDir: string;

beforeEach(async () => {
	await testDb.truncate(['CredentialsEntity', 'SharedCredentials']);
	testOutputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'n8n-export-credentials-test-'));
});

afterEach(() => {
	if (fs.existsSync(testOutputDir)) {
		fs.rmSync(testOutputDir, { recursive: true, force: true });
	}
});

describe.each([true, false])('credential exports with decrypted=%s', (decrypted) => {
	test('exports descriptions', async () => {
		const credential = await createCredentials({
			...(await encryptCredentialData(
				Object.assign(new CredentialsEntity(), {
					name: 'Reporting account',
					type: 'test',
					data: { apiKey: 'test-key' },
				}),
			)),
			description: 'Read-only reporting account',
		});
		const outputFile = path.join(testOutputDir, 'output.json');

		await command.run(['--all', `--output=${outputFile}`, ...(decrypted ? ['--decrypted'] : [])]);

		const exported: Array<{ id: string; description?: string }> = JSON.parse(
			fs.readFileSync(outputFile, 'utf-8'),
		);
		expect(exported).toHaveLength(1);
		expect(exported[0].id).toBe(credential.id);
		expect(exported[0].description).toBe('Read-only reporting account');
		const stored = await Container.get(CredentialsRepository).findOneByOrFail({
			id: credential.id,
		});
		expect(stored.description).toBe('Read-only reporting account');
	});

	test('exports an empty description as null', async () => {
		await createCredentials({
			...(await encryptCredentialData(
				Object.assign(new CredentialsEntity(), {
					name: 'Undescribed account',
					type: 'test',
					data: { apiKey: 'test-key' },
				}),
			)),
		});
		const outputFile = path.join(testOutputDir, 'output.json');

		await command.run(['--all', `--output=${outputFile}`, ...(decrypted ? ['--decrypted'] : [])]);

		const exported: Array<Record<string, unknown>> = JSON.parse(
			fs.readFileSync(outputFile, 'utf-8'),
		);
		expect(exported).toHaveLength(1);
		expect(exported[0]).toHaveProperty('description', null);
	});
});

test('should reject --all with --projectId', async () => {
	const project = await createTeamProject();
	const outputFile = path.join(testOutputDir, 'output.json');

	await command.run(['--all', `--projectId=${project.id}`, `--output=${outputFile}`]);

	expect(fs.existsSync(outputFile)).toBe(false);
});

test('should reject --id with --projectId', async () => {
	const project = await createTeamProject();
	const credential = await createCredentials({ name: 'My credential', type: 'test', data: '' });
	const outputFile = path.join(testOutputDir, 'output.json');

	await command.run([
		`--id=${credential.id}`,
		`--projectId=${project.id}`,
		`--output=${outputFile}`,
	]);

	expect(fs.existsSync(outputFile)).toBe(false);
});

test('should export credentials by project with --projectId', async () => {
	const projectA = await createTeamProject();
	const projectB = await createTeamProject();
	const credentialInProjectA = await createCredentials(
		{ name: 'Project A credential', type: 'test', data: '' },
		projectA,
	);
	await createCredentials({ name: 'Project B credential', type: 'test', data: '' }, projectB);

	const outputFile = path.join(testOutputDir, 'output.json');
	await command.run([`--projectId=${projectA.id}`, `--output=${outputFile}`]);

	const exportedData = JSON.parse(fs.readFileSync(outputFile, 'utf-8'));

	expect(exportedData).toHaveLength(1);
	expect(exportedData[0].id).toBe(credentialInProjectA.id);
	expect(exportedData[0].name).toBe('Project A credential');
});

describe('credential policy', () => {
	const violation: PolicyViolation = {
		kind: 'credential-type-unavailable',
		checkId: 'test.check',
		message: 'not allowed',
	};

	let enforceCredentialDecrypt: MockInstance<PolicyEnforcementService['enforceCredentialDecrypt']>;

	const createEncryptedCredential = async (
		attributes: Partial<CredentialsEntity>,
		project?: Project,
	) =>
		await createCredentials(
			await encryptCredentialData(
				Object.assign(new CredentialsEntity(), {
					name: 'Account',
					type: 'test',
					data: { apiKey: 'test-key' },
					...attributes,
				}),
			),
			project,
		);

	beforeEach(() => {
		enforceCredentialDecrypt = vi.spyOn(
			Container.get(PolicyEnforcementService),
			'enforceCredentialDecrypt',
		);
	});

	afterEach(() => {
		enforceCredentialDecrypt.mockRestore();
	});

	test('exports without the credential policy when the data stays encrypted', async () => {
		await createEncryptedCredential({ type: 'blockedApi' });
		enforceCredentialDecrypt.mockRejectedValue(new PolicyViolationError([violation]));
		const outputFile = path.join(testOutputDir, 'output.json');

		await command.run(['--all', `--output=${outputFile}`]);

		const exported: Array<{ type: string; data: unknown }> = JSON.parse(
			fs.readFileSync(outputFile, 'utf-8'),
		);
		expect(exported).toHaveLength(1);
		expect(typeof exported[0].data).toBe('string');
		expect(enforceCredentialDecrypt).not.toHaveBeenCalled();
	});

	test.each([
		{ scope: 'project', attributes: {}, ownerProjectId: (project: Project) => project.id },
		{
			scope: 'instance',
			attributes: { usageScope: 'instance' as const },
			ownerProjectId: () => null,
		},
	])('judges a $scope credential on its policy scope', async ({ attributes, ownerProjectId }) => {
		const project = await createTeamProject();
		const credential = await createEncryptedCredential(attributes, project);
		const outputFile = path.join(testOutputDir, 'output.json');

		await command.run([`--id=${credential.id}`, '--decrypted', `--output=${outputFile}`]);

		expect(enforceCredentialDecrypt).toHaveBeenCalledWith(
			expect.objectContaining({ credentialId: credential.id, projectId: ownerProjectId(project) }),
			{ kind: 'system', reason: 'cli-export' },
		);
		const exported: Array<{ data: unknown }> = JSON.parse(fs.readFileSync(outputFile, 'utf-8'));
		expect(exported[0].data).toEqual({ apiKey: 'test-key' });
	});
});
