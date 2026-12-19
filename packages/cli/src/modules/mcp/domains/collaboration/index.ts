import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import {
	CredentialsFinderService,
	EventService,
	InstanceWriteAccessService,
} from '@n8n/backend-services';
import {
	isPerson,
	ProjectRelationRepository,
	SharedCredentials,
	SharedCredentialsRepository,
	SharedWorkflow,
	SharedWorkflowRepository,
	UserRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { hasGlobalScope, IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS } from '@n8n/permissions';
import { z } from 'zod';

import { type Call, type Operation, operation, OperationError, permits } from '../../operation';
import { credentialRestrictions } from '../discovery/access';

import { CredentialConnectionStatusProxy } from '@/credentials/credential-connection-status-proxy';
import { ProjectService } from '@/services/project.service.ee';
import { isSamlOrOidcLoginEnabled } from '@/sso.ee/sso-helpers';
import { UserManagementMailer } from '@/user-management/email';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const sharingEnabled = () => Container.get(LicenseState).isSharingLicensed();

function checkWrite(call: Call, scope: Operation['scope'], enabled: () => boolean) {
	if (!permits(call, scope) || !enabled() || call.user.disabled) {
		throw new OperationError('Operation not available.');
	}
	if (Container.get(InstanceWriteAccessService).isReadOnly()) {
		throw new OperationError('This instance is read-only.');
	}
	call.signal.throwIfAborted();
}

async function recipient(call: Call, userId: string) {
	const user = await Container.get(UserRepository).findByIdWithRole(userId, call.ctx);
	if (!user || !isPerson(user) || user.disabled || user.isPending) {
		throw new OperationError('User not available.');
	}
	return user;
}

const sharingTarget = operation({
	name: 'get_user_sharing_target',
	description:
		'Get the personal targetProjectId for an active user ID before sharing a workflow or credential.',
	risk: 'read',
	scope: 'user:list',
	enabled: sharingEnabled,
	input: z.strictObject({ userId: z.uuid() }),
	run: async (call, { userId }) => {
		if (
			!sharingEnabled() ||
			!permits(call, 'user:list') ||
			!hasGlobalScope(call.user, 'user:list')
		) {
			throw new OperationError('Operation not available.');
		}
		const user = await recipient(call, userId);
		const project = await Container.get(ProjectService).getPersonalProject(user);
		if (project?.type !== 'personal') throw new OperationError('Sharing target not available.');
		return { userId, targetProjectId: project.id };
	},
});

async function personalTarget(call: Call, projectId: string) {
	const projects = Container.get(ProjectService);
	if (hasGlobalScope(call.user, 'user:list')) {
		const [owner] = await projects.getPersonalProjectOwners([projectId]);
		if (owner && isPerson(owner.user) && !owner.user.disabled && !owner.user.isPending) {
			return owner.userId;
		}
	}
	throw new OperationError('Sharing target not available.');
}

// Change one relation, not the entire list. A revoke can only remove an existing share.
function workflowSharing(action: 'share' | 'unshare') {
	const scope = { editor: `workflow:${action}` } as const;
	const grant = action === 'share';
	return operation({
		name: `${action}_workflow`,
		description: grant
			? 'Give one personal project edit access to a workflow. This can notify the recipient.'
			: 'Remove one personal project from the workflow editors.',
		risk: 'admin',
		scope,
		enabled: sharingEnabled,
		input: z.strictObject({ workflowId: id, targetProjectId: id }),
		run: async (call, input) => {
			checkWrite(call, scope, sharingEnabled);
			const { workflowId, targetProjectId } = input;
			const workflow = await Container.get(WorkflowFinderService).findWorkflowForUser(
				workflowId,
				call.user,
				['workflow:read', scope.editor],
				{ ctx: call.ctx },
			);
			if (!workflow || (grant && workflow.isArchived)) {
				throw new OperationError('Workflow not available.');
			}
			const current = workflow.shared.find((share) => share.projectId === targetProjectId);
			if (current?.role === 'workflow:owner') throw new OperationError('Cannot change the owner.');
			if (Boolean(current) === grant) return { ...input, changed: false };
			const userId = grant ? await personalTarget(call, targetProjectId) : undefined;
			const manager = Container.get(SharedWorkflowRepository).manager;
			const editors = await manager.transaction(async (em) => {
				if (grant) {
					const { EnterpriseWorkflowService } = await import('@/workflows/workflow.service.ee.js');
					call.signal.throwIfAborted();
					const shares = await Container.get(EnterpriseWorkflowService).shareWithProjects(
						workflowId,
						[targetProjectId],
						em,
					);
					if (!shares.length) throw new OperationError('Sharing target not available.');
				} else {
					call.signal.throwIfAborted();
					const removed = await em.delete(SharedWorkflow, {
						workflowId,
						projectId: targetProjectId,
						role: 'workflow:editor',
					});
					if (!removed.affected) return null;
				}
				return await em.findBy(SharedWorkflow, { workflowId, role: 'workflow:editor' });
			});
			if (!editors) return { ...input, changed: false };
			Container.get(EventService).emit('workflow-sharing-updated', {
				workflowId,
				userIdSharer: call.user.id,
				userIdList: editors.map(({ projectId }) => projectId),
			});
			if (userId) {
				await Container.get(UserManagementMailer).notifyWorkflowShared({
					sharer: call.user,
					newShareeIds: [userId],
					workflow,
				});
			}
			return { ...input, changed: true };
		},
	});
}

async function credentialTarget(call: Call, projectId: string, type: string) {
	const project = await Container.get(ProjectService).getProjectWithScope(
		call.user,
		projectId,
		['project:list'],
		call.ctx,
	);
	const userId = project?.type === 'team' ? undefined : await personalTarget(call, projectId);
	const [restriction] = await credentialRestrictions(projectId, [type]);
	if (restriction !== null) throw new OperationError('Credential type restricted.');
	return userId;
}

function credentialSharing(action: 'share' | 'unshare') {
	const scope = { editor: `credential:${action}` } as const;
	const grant = action === 'share';
	return operation({
		name: `${action}_credential`,
		description: grant
			? 'Let one personal or team project use a credential. This can notify the recipient.'
			: 'Remove one project from the users of a credential. This can affect workflows.',
		risk: 'admin',
		scope,
		enabled: sharingEnabled,
		input: z.strictObject({ credentialId: id, targetProjectId: id }),
		run: async (call, input) => {
			checkWrite(call, scope, sharingEnabled);
			const { credentialId, targetProjectId } = input;
			const credential = await Container.get(CredentialsFinderService).findCredentialForUser(
				credentialId,
				call.user,
				['credential:read', scope.editor],
			);
			if (
				credential?.usageScope !== 'project' ||
				credential.isGlobal ||
				credential.isManaged ||
				credential.pendingAuthorizationExpiresAt ||
				(grant && credential.isResolvable)
			) {
				throw new OperationError('Credential not available.');
			}
			const current = credential.shared.find((share) => share.projectId === targetProjectId);
			if (current?.role === 'credential:owner') {
				throw new OperationError('Cannot change the owner.');
			}
			if (Boolean(current) === grant) return { ...input, changed: false };
			const userId = grant
				? await credentialTarget(call, targetProjectId, credential.type)
				: undefined;
			const manager = Container.get(SharedCredentialsRepository).manager;
			const changed = await manager.transaction(async (em) => {
				if (grant) {
					const { EnterpriseCredentialsService } = await import(
						'@/credentials/credentials.service.ee.js'
					);
					call.signal.throwIfAborted();
					const shares = await Container.get(EnterpriseCredentialsService).shareWithProjects(
						call.user,
						credentialId,
						[targetProjectId],
						em,
					);
					if (!shares.length) throw new OperationError('Sharing target not available.');
				} else {
					call.signal.throwIfAborted();
					const removed = await em.delete(SharedCredentials, {
						credentialsId: credentialId,
						projectId: targetProjectId,
						role: 'credential:user',
					});
					if (!removed.affected) return false;
					await Container.get(CredentialConnectionStatusProxy).cleanupOrphanedEntriesForProjects(
						credentialId,
						[targetProjectId],
						em,
					);
				}
				return true;
			});
			if (!changed) return { ...input, changed };
			Container.get(EventService).emit('credentials-shared', {
				user: call.user,
				credentialType: credential.type,
				credentialId,
				userIdSharer: call.user.id,
				userIdsShareesAdded: grant ? [targetProjectId] : [],
				shareesRemoved: grant ? null : 1,
			});
			if (userId) {
				await Container.get(UserManagementMailer).notifyCredentialsShared({
					sharer: call.user,
					newShareeIds: [userId],
					credentialsName: credential.name,
				});
			}
			return { ...input, changed };
		},
	});
}

const memberRoles = z.enum(['project:viewer', 'project:editor']);
const membersEnabled = () => Container.get(LicenseState).isProjectRoleAdminLicensed();

async function assertManualMembership() {
	if (!Container.get(ModuleRegistry).isActive('provisioning')) {
		// With SSO on, do not change a role if we cannot check who manages it.
		if (isSamlOrOidcLoginEnabled()) throw new OperationError('Membership change not available.');
		return;
	}
	const { ProvisioningService } = await import('@/modules/provisioning.ee/index.js');
	if (await Container.get(ProvisioningService).isProjectRoleManaged()) {
		throw new OperationError('Project roles are managed automatically.');
	}
}

function membership(name: 'add_project_member' | 'change_project_member_role') {
	const add = name === 'add_project_member';
	return operation({
		name,
		description: add
			? 'On request, add one user to a team project as a viewer or editor. This can notify the user.'
			: 'On request, change one team member between viewer and editor.',
		risk: 'admin',
		scope: 'project:manageMembers',
		enabled: membersEnabled,
		input: z.strictObject({ projectId: id, userId: z.uuid(), role: memberRoles }),
		run: async (call, input) => {
			checkWrite(call, 'project:manageMembers', membersEnabled);
			const { projectId, userId, role } = input;
			const projects = Container.get(ProjectService);
			const project = await projects.getProjectWithScope(
				call.user,
				projectId,
				['project:manageMembers'],
				call.ctx,
			);
			if (project?.type !== 'team' || call.user.id === userId) {
				throw new OperationError('Membership change not available.');
			}
			await assertManualMembership();
			const user = await recipient(call, userId);
			if (IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS.includes(user.role.slug)) {
				throw new OperationError('Membership change not available.');
			}
			if (!add) {
				const current = await Container.get(ProjectRelationRepository).findProjectRole({
					projectId,
					userId,
				});
				if (!memberRoles.safeParse(current?.slug).success) {
					throw new OperationError('Cannot change this role.');
				}
			}
			call.signal.throwIfAborted();
			if (add) {
				const { conflicts } = await projects.addUsersWithConflictSemantics(call.user, projectId, [
					{ userId, role },
				]);
				if (conflicts.length) throw new OperationError('Member already has another role.');
			} else {
				await projects.changeUserRoleInProject(call.user, projectId, userId, role);
			}
			return input;
		},
	});
}

export function collaborationActions(): Operation[] {
	return [
		sharingTarget,
		workflowSharing('share'),
		workflowSharing('unshare'),
		credentialSharing('share'),
		credentialSharing('unshare'),
		membership('add_project_member'),
		membership('change_project_member_role'),
	];
}
