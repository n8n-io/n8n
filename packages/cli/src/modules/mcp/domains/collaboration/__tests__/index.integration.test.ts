import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { InstanceWriteAccessService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	ProjectRelationRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { PERSONAL_SPACE_SHARING_SETTING } from '@n8n/permissions';

import { Catalog } from '../../../catalog';
import { type Call, OperationError } from '../../../operation';
import { collaborationActions } from '../index';

import { SecuritySettingsService } from '@/services/security-settings.service';
import * as sso from '@/sso.ee/sso-helpers';
import { UserManagementMailer } from '@/user-management/email';
import '@/workflows/workflow.service.ee';
import { createCredentials } from '@test-integration/db/credentials';
import { createMember, createOwner } from '@test-integration/db/users';

const catalog = new Catalog(collaborationActions());
let call: Call;
let targetProjectId: string;

beforeAll(async () => {
	await testDb.init();
	mockInstance(UserManagementMailer);
	call = {
		user: await createMember(),
		ctx: {},
		scopes: [],
		editorScopes: ['workflow:share', 'workflow:unshare', 'credential:share', 'credential:unshare'],
		signal: new AbortController().signal,
	};
	targetProjectId = (await getPersonalProject(await createMember())).id;
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(() => {
	vi.spyOn(Container.get(LicenseState), 'isSharingLicensed').mockReturnValue(true);
	vi.spyOn(Container.get(InstanceWriteAccessService), 'isReadOnly').mockReturnValue(false);
});

it('adds one personal workflow editor once without replacing existing shares', async () => {
	const { id: workflowId } = await createWorkflow({}, call.user);
	const shares = Container.get(SharedWorkflowRepository);
	const other = await getPersonalProject(await createMember());
	await shares.save({ workflowId, projectId: other.id, role: 'workflow:editor' });
	const input = { workflowId, targetProjectId };
	const request = { name: 'share_workflow', input };
	await expect(catalog.execute(call, 'admin_operation', request)).resolves.toEqual({
		...input,
		changed: true,
	});
	await expect(catalog.execute(call, 'admin_operation', request)).resolves.toEqual({
		...input,
		changed: false,
	});
	expect(await shares.findBy({ workflowId })).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ projectId: targetProjectId, role: 'workflow:editor' }),
			expect.objectContaining({ projectId: other.id, role: 'workflow:editor' }),
			expect.objectContaining({ role: 'workflow:owner' }),
		]),
	);
});

it('removes only the selected editor with the unshare grant', async () => {
	const { id: workflowId } = await createWorkflow({}, call.user);
	const shares = Container.get(SharedWorkflowRepository);
	await shares.save({ workflowId, projectId: targetProjectId, role: 'workflow:editor' });
	const input = { workflowId, targetProjectId };
	const request = { name: 'unshare_workflow', input };
	await expect(
		catalog.execute({ ...call, editorScopes: ['workflow:share'] }, 'admin_operation', request),
	).rejects.toThrow('Operation not available');
	await expect(
		catalog.execute({ ...call, editorScopes: ['workflow:unshare'] }, 'admin_operation', request),
	).resolves.toEqual({ ...input, changed: true });
	expect(await shares.findBy({ workflowId })).toMatchObject([{ role: 'workflow:owner' }]);
});

it('rejects team workflow targets and keeps the owner', async () => {
	const { id: workflowId } = await createWorkflow({}, call.user);
	const team = await createTeamProject('Team', call.user);
	const owner = await getPersonalProject(call.user);
	await expect(
		catalog.execute(call, 'admin_operation', {
			name: 'share_workflow',
			input: { workflowId, targetProjectId: team.id },
		}),
	).rejects.toThrow('Sharing target not available');
	await expect(
		catalog.execute(call, 'admin_operation', {
			name: 'unshare_workflow',
			input: { workflowId, targetProjectId: owner.id },
		}),
	).rejects.toThrow('Cannot change the owner');
	expect(await Container.get(SharedWorkflowRepository).findBy({ workflowId })).toMatchObject([
		{ projectId: owner.id, role: 'workflow:owner' },
	]);
});

it('grants and revokes use of one credential on a team without returning credential data', async () => {
	const owner = await getPersonalProject(call.user);
	const { id: credentialId } = await createCredentials(undefined, owner);
	const team = await createTeamProject('Team', call.user);
	const input = { credentialId, targetProjectId: team.id };
	const shares = Container.get(SharedCredentialsRepository);
	await expect(
		catalog.execute(call, 'admin_operation', { name: 'share_credential', input }),
	).resolves.toEqual({ ...input, changed: true });
	const granted = await shares.findOneBy({ credentialsId: credentialId, projectId: team.id });
	expect(granted?.role).toBe('credential:user');
	await expect(
		catalog.execute(call, 'admin_operation', { name: 'unshare_credential', input }),
	).resolves.toEqual({ ...input, changed: true });
	expect(await shares.findBy({ credentialsId: credentialId })).toMatchObject([
		{ projectId: owner.id, role: 'credential:owner' },
	]);
});

it('checks the current credential rights and team visibility', async () => {
	const owner = await getPersonalProject(call.user);
	const { id: credentialId } = await createCredentials(undefined, owner);
	const team = await createTeamProject();
	const request = { name: 'share_credential', input: { credentialId, targetProjectId: team.id } };
	await expect(catalog.execute(call, 'admin_operation', request)).rejects.toThrow(
		'Sharing target not available',
	);
	await expect(
		catalog.execute({ ...call, user: await createMember() }, 'admin_operation', request),
	).rejects.toThrow('Credential not available');
});

it('can revoke a share after personal space sharing stops', async () => {
	const settings = Container.get(SecuritySettingsService);
	const owner = await getPersonalProject(call.user);
	const { id: credentialId } = await createCredentials(undefined, owner);
	const input = { credentialId, targetProjectId };
	const request = { name: 'share_credential', input };
	await catalog.execute(call, 'admin_operation', request);
	await settings.setPersonalSpaceSetting(PERSONAL_SPACE_SHARING_SETTING, false);
	try {
		await expect(
			catalog.execute(call, 'admin_operation', { name: 'unshare_credential', input }),
		).resolves.toEqual({ ...input, changed: true });
		await expect(catalog.execute(call, 'admin_operation', request)).rejects.toThrow(
			'Credential not available',
		);
	} finally {
		await settings.setPersonalSpaceSetting(PERSONAL_SPACE_SHARING_SETTING, true);
	}
});

it('adds a team member without replacing an existing role, then changes it on request', async () => {
	const license = Container.get(LicenseState);
	vi.spyOn(license, 'isProjectRoleAdminLicensed').mockReturnValue(true);
	vi.spyOn(license, 'isProjectRoleViewerLicensed').mockReturnValue(true);
	vi.spyOn(license, 'isProjectRoleEditorLicensed').mockReturnValue(true);
	const admin: Call = { ...call, user: await createOwner(), scopes: ['project:manageMembers'] };
	const { id: projectId } = await createTeamProject();
	const { id: userId } = await createMember();
	const input = { projectId, userId, role: 'project:viewer' };
	const add = { name: 'add_project_member', input };
	const edit = { ...input, role: 'project:editor' };
	const role = async () =>
		(await Container.get(ProjectRelationRepository).findProjectRole({ projectId, userId }))?.slug;
	await expect(
		catalog.execute({ ...admin, user: call.user }, 'admin_operation', add),
	).rejects.toThrow('Membership change not available');
	await catalog.execute(admin, 'admin_operation', add);
	await expect(catalog.execute(admin, 'admin_operation', { ...add, input: edit })).rejects.toThrow(
		'role',
	);
	expect(await role()).toBe('project:viewer');
	await catalog.execute(admin, 'admin_operation', {
		name: 'change_project_member_role',
		input: edit,
	});
	expect(await role()).toBe('project:editor');
});

it('preserves team membership when project roles are provisioned', async () => {
	vi.spyOn(Container.get(LicenseState), 'isProjectRoleAdminLicensed').mockReturnValue(true);
	vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(true);
	vi.spyOn(sso, 'isSamlOrOidcLoginEnabled').mockReturnValue(true);
	const config = Container.get(GlobalConfig).sso.provisioning;
	const original = config.scopesProvisionProjectRoles;
	const admin: Call = { ...call, scopes: ['project:manageMembers'] };
	const { id: projectId } = await createTeamProject('Managed', call.user);
	const { id: userId } = await createMember();
	const input = { projectId, userId, role: 'project:viewer' };
	try {
		config.scopesProvisionProjectRoles = true;
		await expect(
			catalog.execute(admin, 'admin_operation', { name: 'add_project_member', input }),
		).rejects.toEqual(new OperationError('Project roles are managed automatically.'));
		expect(
			await Container.get(ProjectRelationRepository).findProjectRole({ projectId, userId }),
		).toBeNull();
	} finally {
		config.scopesProvisionProjectRoles = original;
	}
});
