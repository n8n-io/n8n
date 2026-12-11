import {
	AcceptSkillSourceUpdatesDto,
	CatalogSkillFileQueryDto,
	ListSkillSourcesQueryDto,
	ReviewSkillSourceUpdateQueryDto,
	SkillSourceCommitQueryDto,
	ConnectSkillSourceDto,
	MoveSkillSourceDto,
	DiscoverSkillSourceDto,
	ListSkillSourceCredentialsQueryDto,
	ListSkillSourceRepositoriesQueryDto,
	ReplaceSkillSourceCredentialDto,
	DeleteSkillSourceQueryDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	GlobalScope,
	Middleware,
	Param,
	Post,
	ProjectScope,
	Query,
	RestController,
} from '@n8n/decorators';
import type { NextFunction, Request, Response } from 'express';

import { SkillSourceService } from '../services/skill-source.service';
import { SkillSyncFlagGate } from '../services/skill-sync-flag-gate';
import { SkillSyncService } from '../services/skill-sync.service';
import { SkillsGate } from '../services/skills-gate';

/**
 * Skill Sync: connect, import, check, and review updates.
 * The services also check the per-user flag for callers outside this controller.
 * The source's scope decides access after the flag gate answers 404 when disabled.
 */
@RestController('/skill-sources')
export class SkillSourceController {
	constructor(
		private readonly skillSourceService: SkillSourceService,
		private readonly skillSyncService: SkillSyncService,
		private readonly flagGate: SkillSyncFlagGate,
	) {}

	/**
	 * Runs before the request is validated, so every request answers 404 while skills or the
	 * Skill Sync flag of the user are off.
	 */
	@Middleware()
	async requireSkillSyncEnabled(req: AuthenticatedRequest, res: Response, next: NextFunction) {
		if (!(await this.flagGate.isEnabled(req.user))) {
			res.status(404).send('Not found');
			return;
		}
		next();
	}

	@Get('/catalog/file')
	@GlobalScope('skill:read')
	async catalogFile(
		req: AuthenticatedRequest,
		_res: Response,
		@Query query: CatalogSkillFileQueryDto,
	) {
		return await this.skillSourceService.readCatalogFile(req.user, query, null);
	}

	/** The credentials that can read a private source in the scope, for the credential select. */
	@Get('/credentials')
	async credentials(
		req: AuthenticatedRequest,
		_res: Response,
		@Query query: ListSkillSourceCredentialsQueryDto,
	) {
		return await this.skillSourceService.listCredentials(req.user, query);
	}

	/** The repositories that a credential can read, to pick one in place of a link. */
	@Get('/repositories')
	async repositories(
		req: AuthenticatedRequest,
		_res: Response,
		@Query query: ListSkillSourceRepositoriesQueryDto,
	) {
		return await this.skillSourceService.listRepositories(req.user, query);
	}

	/** Reads a link and lists its skills for the picker. Writes nothing. */
	@Post('/discover')
	async discover(req: AuthenticatedRequest, _res: Response, @Body payload: DiscoverSkillSourceDto) {
		return await this.skillSourceService.discover(req.user, payload);
	}

	/** Connects the source in the chosen scope and imports the picked skills. */
	@Post('/')
	async connect(req: AuthenticatedRequest, _res: Response, @Body payload: ConnectSkillSourceDto) {
		return await this.skillSourceService.connect(req.user, payload);
	}

	/** The sources that the user can see, each with its counts, for its row in the skills table. */
	@Get('/')
	async list(req: AuthenticatedRequest, _res: Response, @Query query: ListSkillSourcesQueryDto) {
		return await this.skillSourceService.list(req.user, query);
	}

	// Resource-dependent scope checks run in the service. GlobalScope would exclude project roles.
	@Post('/:sourceId/move/preview')
	async previewMove(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Body payload: MoveSkillSourceDto,
	) {
		return await this.skillSourceService.previewMove(req.user, sourceId, payload);
	}

	@Post('/:sourceId/move')
	async move(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Body payload: MoveSkillSourceDto,
	) {
		return await this.skillSourceService.move(req.user, sourceId, payload);
	}

	/** The source's scope decides access. The service checks its delete permission. */
	@Delete('/:sourceId')
	async delete(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Query query: DeleteSkillSourceQueryDto,
	) {
		await this.skillSourceService.delete(req.user, sourceId, query);
		return { ok: true };
	}

	@Get('/:sourceId/credentials')
	async replacementCredentials(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
	) {
		return await this.skillSourceService.listReplacementCredentials(req.user, sourceId, null);
	}

	@Post('/:sourceId/credential')
	async replaceCredential(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Body payload: ReplaceSkillSourceCredentialDto,
	) {
		await this.skillSourceService.replaceCredential(req.user, sourceId, payload.credentialId, null);
		return { ok: true };
	}

	/**
	 * Check for updates: checks the source, as the hourly check does. A source checked less
	 * than a minute ago is not checked again.
	 */
	@Post('/:sourceId/check')
	async checkNow(req: AuthenticatedRequest, _res: Response, @Param('sourceId') sourceId: string) {
		return await this.skillSyncService.checkNow(req.user, sourceId);
	}

	@Get('/:sourceId/updates')
	async updates(req: AuthenticatedRequest, _res: Response, @Param('sourceId') sourceId: string) {
		return await this.skillSyncService.listUpdates(req.user, sourceId);
	}

	@Get('/:sourceId/updates/:skillId')
	async reviewUpdate(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Param('skillId') skillId: string,
		@Query query: ReviewSkillSourceUpdateQueryDto,
	) {
		return await this.skillSyncService.reviewUpdate(req.user, sourceId, skillId, query);
	}

	@Get('/:sourceId/commit')
	async commit(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Query query: SkillSourceCommitQueryDto,
	) {
		return await this.skillSyncService.describeUpdateCommit(req.user, sourceId, query.revision);
	}

	@Post('/:sourceId/updates/accept')
	async acceptUpdates(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Body payload: AcceptSkillSourceUpdatesDto,
	) {
		return await this.skillSyncService.acceptUpdates(req.user, sourceId, payload);
	}
}

/**
 * Unlinks one synced skill so it becomes a normal editable skill. Available while skills are on,
 * even when Skill Sync is off for the user or the instance, so synced skills are not stranded
 * read-only without update review.
 */
@RestController('/skill-sources/skills')
export class SyncedSkillController {
	constructor(
		private readonly skillSyncService: SkillSyncService,
		private readonly skillsGate: SkillsGate,
	) {}

	/** Runs before the request is handled, so the route answers 404 while skills are off. */
	@Middleware()
	requireSkillsEnabled(_req: Request, res: Response, next: NextFunction) {
		if (!this.skillsGate.isEnabled) {
			res.status(404).send('Not found');
			return;
		}
		next();
	}

	/**
	 * Stop syncing one skill: it becomes a normal skill that n8n can edit and keeps its versions.
	 */
	@Post('/:skillId/stop-syncing')
	async stopSyncing(req: AuthenticatedRequest, _res: Response, @Param('skillId') skillId: string) {
		await this.skillSyncService.stopSyncing(req.user, skillId);
		return { ok: true };
	}
}

@RestController('/projects/:projectId/skill-sources')
export class ProjectSkillSourceController {
	constructor(
		private readonly skillSourceService: SkillSourceService,
		private readonly flagGate: SkillSyncFlagGate,
	) {}

	@Middleware()
	async requireSkillSyncEnabled(req: AuthenticatedRequest, res: Response, next: NextFunction) {
		if (!(await this.flagGate.isEnabled(req.user))) {
			res.status(404).send('Not found');
			return;
		}
		next();
	}

	@Get('/catalog/file')
	@ProjectScope('projectSkill:read')
	async catalogFile(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId') projectId: string,
		@Query query: CatalogSkillFileQueryDto,
	) {
		return await this.skillSourceService.readCatalogFile(req.user, query, projectId);
	}

	@Get('/:sourceId/credentials')
	async credentials(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Param('projectId') projectId: string,
	) {
		return await this.skillSourceService.listReplacementCredentials(req.user, sourceId, projectId);
	}

	@Post('/:sourceId/credential')
	async replace(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('sourceId') sourceId: string,
		@Param('projectId') projectId: string,
		@Body payload: ReplaceSkillSourceCredentialDto,
	) {
		await this.skillSourceService.replaceCredential(
			req.user,
			sourceId,
			payload.credentialId,
			projectId,
		);
		return { ok: true };
	}
}
