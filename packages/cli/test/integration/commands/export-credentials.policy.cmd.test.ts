/**
 * One command run per file: the policy module registers its implementation once per process,
 * so a second `init()` in the same file would throw.
 */
import {
	createTeamProject,
	getPersonalProject,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { LICENSE_FEATURES, type BooleanLicenseFeature } from '@n8n/constants';
import { Container } from '@n8n/di';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import '@/zod-alias-support';
import { ExportCredentialsCommand } from '@/commands/export/credentials';
import { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { CREDENTIAL_TYPES_KIND } from '@/modules/type-availability-policies/constants';
import { TypeAvailabilityPolicyService } from '@/modules/type-availability-policies/type-availability-policy.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { setupTestCommand } from '@test-integration/utils/test-command';

import { saveCredential, shareCredentialWithProjects } from '../shared/db/credentials';
import { createMember, createOwner } from '../shared/db/users';

const BLOCKED = 'githubApi';
const ALLOWED = 'httpBasicAuth';

beforeAll(async () => {
	await testModules.loadModules(['policy-infrastructure', 'type-availability-policies']);
});

mockInstance(LoadNodesAndCredentials, { loaders: {} });
mockInstance(License, {
	isLicensed: (feature: BooleanLicenseFeature) =>
		feature === LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES,
});
const command = setupTestCommand(ExportCredentialsCommand);

afterAll(async () => {
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
		'SharedCredentials',
		'CredentialsEntity',
	]);
});

test('export:credentials --decrypted stops on a type that the owner project blocks, from a project it is shared with', async () => {
	const owner = await createOwner();
	// A team project, because only a team project can have a policy.
	const project = await createTeamProject('Blocking project', await createMember());
	const exportedProject = await getPersonalProject(owner);
	const role = 'credential:owner';
	await saveCredential(
		{ name: ALLOWED, type: ALLOWED, data: { secret: 'x' } },
		{ project: exportedProject, role },
	);
	const blocked = await saveCredential(
		{ name: BLOCKED, type: BLOCKED, data: { secret: 'x' } },
		{ project, role },
	);
	await shareCredentialWithProjects(blocked, [exportedProject]);
	await Container.get(TypeAvailabilityPolicyService).setEffectivePolicy(
		CREDENTIAL_TYPES_KIND,
		project.id,
		{
			rules: [{ id: 'deny-github', action: 'deny', selector: { kind: 'name', value: BLOCKED } }],
			defaultAction: 'allow',
		},
		0,
		owner.id,
	);
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'n8n-credential-export-'));
	const outputPath = path.join(directory, 'credentials.json');

	try {
		await expect(
			command.run([`--projectId=${exportedProject.id}`, '--decrypted', `--output=${outputPath}`]),
		).rejects.toThrow(PolicyViolationError);
		expect(fs.existsSync(outputPath)).toBe(false);
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});
