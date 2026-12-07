import type { InstanceAiApprovalMode, InstanceAiApprovalPreferences } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';

import { UserService } from '@/services/user.service';
import { toUserLike } from '@/utils/to-user-like';

import { InstanceAiAdapterService } from '../instance-ai.adapter.service';

/**
 * The user's approval mode. Auto needs the rollout flag. Without it, every run
 * is Manual. With it, a user without a saved choice gets Auto.
 */
@Service()
export class InstanceAiApprovalModeService {
	constructor(
		private readonly adapterService: InstanceAiAdapterService,
		private readonly userService: UserService,
		private readonly eventService: EventService,
	) {}

	resolveMode(user: User, approvalModesEnabled: boolean): InstanceAiApprovalMode {
		if (!approvalModesEnabled) return 'manual';
		return user.settings?.instanceAi?.approvalMode ?? 'auto';
	}

	async getPreferences(user: User): Promise<InstanceAiApprovalPreferences> {
		const { approvalModesEnabled } = await this.adapterService.resolveExperimentGates(user);
		return {
			approvalMode: this.resolveMode(user, approvalModesEnabled),
			approvalModesAvailable: approvalModesEnabled,
		};
	}

	async saveMode(
		user: User,
		approvalMode: InstanceAiApprovalMode,
	): Promise<InstanceAiApprovalPreferences> {
		const { approvalModesEnabled } = await this.adapterService.resolveExperimentGates(user);
		if (!approvalModesEnabled) {
			throw new BadRequestError('Approval modes are not available for this user');
		}
		const previousMode = this.resolveMode(user, approvalModesEnabled);
		await this.userService.updateSettings(user.id, {
			instanceAi: { ...user.settings?.instanceAi, approvalMode },
		});
		if (previousMode !== approvalMode) {
			this.eventService.emit('instance-ai-approval-mode-updated', {
				user: toUserLike(user),
				from: previousMode,
				to: approvalMode,
			});
		}
		return { approvalMode, approvalModesAvailable: true };
	}
}
