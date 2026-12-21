import { LicenseState } from '@n8n/backend-common';
import { InstanceWriteAccessService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GLOBAL_MEMBER_ROLE, Person, Project, UserRepository } from '@n8n/db';

import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';
import { collaborationActions } from '../index';

import { ProjectService } from '@/services/project.service.ee';

const userId = '030752ef-3b75-4638-ad53-008943a8befc';
const catalog = new Catalog(collaborationActions());
const call: Call = {
	user: Object.assign(new Person(), { id: 'caller', role: GLOBAL_MEMBER_ROLE }),
	ctx: {},
	scopes: ['user:list'],
	editorScopes: ['workflow:share'],
	signal: new AbortController().signal,
};
const lookup = { name: 'get_user_sharing_target', input: { userId } };
const share = {
	name: 'share_workflow',
	input: { workflowId: 'workflow', targetProjectId: 'personal' },
};
const add = {
	name: 'add_project_member',
	input: { userId, projectId: 'team', role: 'project:editor' },
};
const admin: Call = { ...call, scopes: ['project:manageMembers'] };
const users = mockInstance(UserRepository);
const projects = mockInstance(ProjectService);
const license = mockInstance(LicenseState);
const access = mockInstance(InstanceWriteAccessService);

beforeEach(() => {
	license.isSharingLicensed.mockReturnValue(true);
	license.isProjectRoleAdminLicensed.mockReturnValue(true);
	access.isReadOnly.mockReturnValue(false);
});

it('resolves a known user to a personal share target without sending a profile', async () => {
	users.findByIdWithRole.mockResolvedValue(
		Object.assign(new Person(), { id: userId, email: 'other@example.com' }),
	);
	projects.getPersonalProject.mockResolvedValue(
		Object.assign(new Project(), { id: 'personal', type: 'personal' as const, name: 'Other' }),
	);
	await expect(catalog.execute(call, 'read_operation', lookup)).resolves.toEqual({
		userId,
		targetProjectId: 'personal',
	});
});

it.each([{ disabled: true }, { isPending: true }])('rejects an inactive user %o', async (state) => {
	users.findByIdWithRole.mockResolvedValue(Object.assign(new Person(), state));
	await expect(catalog.execute(call, 'read_operation', lookup)).rejects.toThrow(
		'User not available',
	);
});

it('requires the current sharing license for lookup and grant', async () => {
	license.isSharingLicensed.mockReturnValue(false);
	await expect(catalog.execute(call, 'read_operation', lookup)).rejects.toThrow('not available');
	await expect(catalog.execute(call, 'admin_operation', share)).rejects.toThrow('not available');
});

it('rejects access changes on a read-only instance', async () => {
	access.isReadOnly.mockReturnValue(true);
	await expect(catalog.execute(call, 'admin_operation', share)).rejects.toThrow('read-only');
	await expect(catalog.execute(admin, 'admin_operation', add)).rejects.toThrow('read-only');
});

it('requires a membership grant and the admin route', async () => {
	await expect(catalog.execute(call, 'admin_operation', add)).rejects.toThrow('not available');
	await expect(catalog.execute(admin, 'write_operation', add)).rejects.toThrow('not available');
});

it.each(['project:personalOwner', 'project:admin', 'global:owner', 'custom'])(
	'rejects a role outside the membership choices: %s',
	async (role) => {
		const input = { ...add.input, role };
		await expect(catalog.execute(admin, 'admin_operation', { ...add, input })).rejects.toThrow(
			'Invalid input for role',
		);
	},
);

it.each([{ targetProjectId: '' }, { targetProjectId: 'two projects' }, { shareWithIds: [] }])(
	'accepts only one project identifier: %o',
	async (extra) => {
		const input = { ...share.input, ...extra };
		await expect(catalog.execute(call, 'admin_operation', { ...share, input })).rejects.toThrow(
			'Invalid input',
		);
	},
);
