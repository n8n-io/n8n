import {
	ChangeUserLocalePublicDto,
	CreateUsersPublicDto,
	DeleteUserQueryPublicDto,
	GetUserQueryDto,
	InvitedUsersPublicDto,
	ListUsersQueryDto,
	RoleChangeRequestDto,
	UserListPublicDto,
	UserPublicDto,
	userIdentifierParamSchema,
	userUuidParamSchema,
} from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { isPerson, type User } from '@n8n/db';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiHidden,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Body,
	Delete,
	EnabledWhen,
	Get,
	GlobalScope,
	Licensed,
	Param,
	Patch,
	Post,
	PublicApiController,
	Query,
	RequiresUserQuota,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { Response } from 'express';
import pick from 'lodash/pick';

import { NotFoundError } from '@n8n/errors';
import {
	encodeNextCursor,
	resolveOffsetPagination,
} from '@/public-api/v1/shared/services/pagination.service';
import { ProjectService } from '@/services/project.service.ee';
import { UserService } from '@/services/user.service';
import type { PublicApiRequest } from '@/public-api/public-api-client';

const tags = ['User'];

const userProperties = ['id', 'email', 'firstName', 'lastName', 'isPending', 'mfaEnabled'] as const;

function toPublicApiUser(user: User, options?: { includeRole: boolean }): UserPublicDto {
	const { id } = user;
	// A service account has no email, no name and no MFA, and never waits for an invite.
	const fields = isPerson(user)
		? pick(user, ...userProperties)
		: {
				id,
				email: null,
				firstName: null,
				lastName: null,
				isPending: false,
				mfaEnabled: false,
			};
	const publicApiUser = {
		...fields,
		createdAt: user.createdAt.toISOString(),
		updatedAt: user.updatedAt.toISOString(),
	};

	return options?.includeRole ? { ...publicApiUser, role: user.role?.slug } : publicApiUser;
}

@PublicApiController('/users')
export class UsersPublicController {
	constructor(
		private readonly userService: UserService,
		private readonly projectService: ProjectService,
		private readonly eventService: EventService,
	) {}

	@Get('/')
	@ApiKeyScope('user:list')
	@RequiresUserQuota()
	@ApiSummary('Retrieve all users')
	@ApiDescription('Retrieve all users from your instance. Only available for the instance owner.')
	@ApiTags(tags)
	@ApiResponse(200, UserListPublicDto)
	@ApiErrorResponse(404, { description: 'The given `projectId` does not exist.' })
	async getUsers(
		req: PublicApiRequest,
		_res: Response,
		@Query query: ListUsersQueryDto,
	): Promise<UserListPublicDto> {
		const { includeRole, projectId } = query;
		const { offset, limit } = resolveOffsetPagination(query);

		await this.userService.assertGetUsersAccess(req.user, projectId);

		const userIdsInProject = projectId
			? await this.projectService.findUserIdsByProjectId(projectId)
			: undefined;

		const { users, count } = await this.userService.getUsersAndCount({
			ids: userIdsInProject,
			limit,
			offset,
		});

		this.eventService.emit('user-retrieved-all-users', {
			userId: req.user.id,
			publicApi: req.publicApiClient,
		});

		return {
			data: users.map((user) => toPublicApiUser(user, { includeRole })),
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Get('/:userId')
	@ApiKeyScope('user:read')
	@RequiresUserQuota()
	@ApiSummary('Get user by ID/Email')
	@ApiDescription('Retrieve a user from your instance. Only available for the instance owner.')
	@ApiTags(tags)
	@ApiResponse(200, UserPublicDto)
	@ApiErrorResponse(404, { description: 'No user with that ID or email.' })
	async getUser(
		req: PublicApiRequest,
		_res: Response,
		@Param('userId', userIdentifierParamSchema) userId: string,
		@Query query: GetUserQueryDto,
	): Promise<UserPublicDto> {
		const { includeRole } = query;

		const user = await this.userService.getUser(userId);
		if (!user) {
			throw new NotFoundError(`Could not find user with id: ${userId}`);
		}

		this.eventService.emit('user-retrieved-user', {
			userId: req.user.id,
			publicApi: req.publicApiClient,
		});

		return toPublicApiUser(user, { includeRole });
	}

	@Post('/')
	@ApiKeyScope('user:create')
	@ApiSummary('Create multiple users')
	@ApiDescription('Create one or more users.')
	@ApiTags(tags)
	@ApiResponse(201, InvitedUsersPublicDto)
	async createUser(
		req: PublicApiRequest,
		_res: Response,
		@Body body: CreateUsersPublicDto,
	): Promise<InvitedUsersPublicDto> {
		return await this.userService.inviteUser(req.user, body, req.publicApiClient, req.ctx);
	}

	@Delete('/:userId')
	@ApiKeyScope('user:delete')
	@ApiSummary('Delete user')
	@ApiDescription('Delete a user from your instance.')
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(404)
	async deleteUser(
		req: PublicApiRequest,
		_res: Response,
		@Param('userId', userUuidParamSchema) userId: string,
		@Query query: DeleteUserQueryPublicDto,
	): Promise<void> {
		await this.userService.deleteUser(
			req.user,
			userId,
			query.transferId,
			req.publicApiClient,
			req.ctx,
		);
	}

	@Patch('/:userId/role')
	@Licensed('feat:advancedPermissions')
	@ApiKeyScope('user:changeRole')
	@ApiSummary("Change a user's global role")
	@ApiDescription("Change a user's global role")
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(404)
	async changeRole(
		req: PublicApiRequest,
		_res: Response,
		@Param('userId', userUuidParamSchema) userId: string,
		@Body body: RoleChangeRequestDto,
	): Promise<void> {
		await this.userService.changeGlobalRole(req.user, userId, body, req.publicApiClient);
	}

	@Patch('/:userId/locale')
	@EnabledWhen(() => Container.get(GlobalConfig).canvasOnly.enabled)
	@ApiHidden()
	@ApiKeyScope('user:changeLocale')
	@GlobalScope('user:changeLocale')
	@ApiSummary("Preview: Change a user's language")
	@ApiDescription(
		"**Preview** — breaking changes may still occur without major version bump.\n\nSets the UI language of a user. Works only with `N8N_CANVAS_ONLY=true`. Set `locale` to a language that the instance offers in its locales folder (`N8N_LOCALES_DIR`), or to `null` to show the instance's default language. A language that is not available is rejected with 400.",
	)
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(404)
	async changeLocale(
		_req: PublicApiRequest,
		_res: Response,
		@Param('userId', userUuidParamSchema) userId: string,
		@Body body: ChangeUserLocalePublicDto,
	): Promise<void> {
		await this.userService.changeLocale(userId, body.locale);
	}
}
