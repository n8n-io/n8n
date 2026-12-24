import {
	InstanceAiAdminSettingsUpdateRequest,
	InstanceAiUserPreferencesUpdateRequestDto,
	InstanceAiVerifyModelRequest,
	InstanceAiVerifySandboxRequest,
	InstanceAiVerifySearchRequest,
} from '@n8n/api-types';
import type { InstanceAiApprovalPreferences } from '@n8n/api-types';
import { AuthenticatedRequest } from '@n8n/db';
import { Container } from '@n8n/di';
import { Body, Get, GlobalScope, OnPubSubEvent, Post, Put, RestController } from '@n8n/decorators';
import { ForbiddenError } from '@n8n/errors';
import type { Response } from 'express';

import { InstanceAiApprovalModeService } from './approval-review/approval-mode.service';
import { InstanceAiAdminSettingsService } from './instance-ai-admin-settings.service';
import { InstanceAiModelCatalogService } from './instance-ai-model-catalog.service';
import { InstanceAiModelService } from './instance-ai-model.service';
import { InstanceAiSettingsService } from './instance-ai-settings.service';
import { InstanceAiVerificationService } from './instance-ai-verification.service';

/**
 * Routes that both Assistant runtimes use: the settings and the credits. This
 * controller loads always, with the instance-ai module, so it must not depend
 * on the agents module. Routes that only the Assistant agent uses go in
 * `AssistantAgentController`, which serves the same base path.
 */
@RestController('/assistant')
export class AssistantController {
	constructor(
		private readonly settingsService: InstanceAiSettingsService,
		private readonly modelService: InstanceAiModelService,
		private readonly modelCatalogService: InstanceAiModelCatalogService,
		private readonly adminSettingsService: InstanceAiAdminSettingsService,
		private readonly approvalModeService: InstanceAiApprovalModeService,
	) {}

	// ── Credits ──────────────────────────────────────────────────────────────

	@Get('/credits')
	@GlobalScope('instanceAi:message')
	async getCredits(req: AuthenticatedRequest) {
		if (!this.settingsService.isInstanceAiEnabled()) {
			throw new ForbiddenError('Instance AI is disabled');
		}
		return await this.modelService.getCredits(req.user);
	}

	// ── User preferences (per-user, self-service) ──────────────────────────

	@Get('/preferences')
	@GlobalScope('instanceAi:message')
	getUserPreferences(req: AuthenticatedRequest): InstanceAiApprovalPreferences {
		return this.approvalModeService.getPreferences(req.user);
	}

	@Put('/preferences')
	@GlobalScope('instanceAi:message')
	async updateUserPreferences(
		req: AuthenticatedRequest,
		_res: Response,
		@Body payload: InstanceAiUserPreferencesUpdateRequestDto,
	): Promise<InstanceAiApprovalPreferences> {
		return await this.approvalModeService.saveMode(req.user, payload.approvalMode);
	}

	// ── Admin settings (owner/admin only) ──────────────────────────────────

	@Get('/settings')
	@GlobalScope('instanceAi:manage')
	async getAdminSettings(_req: AuthenticatedRequest) {
		return await this.adminSettingsService.getAdminSettings();
	}

	@Get('/settings/models')
	@GlobalScope('instanceAi:manage')
	async getModelCatalog(_req: AuthenticatedRequest) {
		return await this.modelCatalogService.getModels();
	}

	@Put('/settings')
	@GlobalScope('instanceAi:manage')
	async updateAdminSettings(
		req: AuthenticatedRequest,
		_res: Response,
		@Body payload: InstanceAiAdminSettingsUpdateRequest,
	) {
		return await this.adminSettingsService.updateAdminSettings(payload, req.user);
	}

	@Post('/settings/verify/model')
	@GlobalScope('instanceAi:manage')
	async verifyModel(
		req: AuthenticatedRequest,
		_res: Response,
		@Body payload: InstanceAiVerifyModelRequest,
	) {
		return await Container.get(InstanceAiVerificationService).verifyModel(req.user, payload);
	}

	@Post('/settings/verify/sandbox')
	@GlobalScope('instanceAi:manage')
	async verifySandbox(
		req: AuthenticatedRequest,
		_res: Response,
		@Body payload: InstanceAiVerifySandboxRequest,
	) {
		return await Container.get(InstanceAiVerificationService).verifySandbox(req.user, payload);
	}

	@Post('/settings/verify/search')
	@GlobalScope('instanceAi:manage')
	async verifySearch(
		req: AuthenticatedRequest,
		_res: Response,
		@Body payload: InstanceAiVerifySearchRequest,
	) {
		return await Container.get(InstanceAiVerificationService).verifySearch(req.user, payload);
	}

	@Get('/settings/service-credentials')
	@GlobalScope('instanceAi:manage')
	async listServiceCredentials(_req: AuthenticatedRequest) {
		return await this.settingsService.listInstanceServiceCredentials();
	}

	@Get('/settings/model-credentials')
	@GlobalScope('instanceAi:manage')
	async listInstanceModelCredentials(req: AuthenticatedRequest) {
		return await this.settingsService.listInstanceModelCredentials(req.user);
	}

	@OnPubSubEvent('reload-instance-ai-settings', { instanceType: 'main' })
	async reloadAdminSettings() {
		await this.adminSettingsService.reloadAdminSettings();
	}
}
