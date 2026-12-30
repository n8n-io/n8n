import type { InstanceAiApprovalMode, InstanceAiApprovalPreferences } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

import { UserService } from '@/services/user.service';
import { toUserLike } from '@/utils/to-user-like';

/** The user's approval mode. A user without a saved choice gets Auto. */
@Service()
export class InstanceAiApprovalModeService {
	constructor(
		private readonly userService: UserService,
		private readonly eventService: EventService,
	) {}

	resolveMode(user: User): InstanceAiApprovalMode {
		return user.settings?.instanceAi?.approvalMode ?? 'auto';
	}

	getPreferences(user: User): InstanceAiApprovalPreferences {
		return { approvalMode: this.resolveMode(user) };
	}

	async saveMode(
		user: User,
		approvalMode: InstanceAiApprovalMode,
	): Promise<InstanceAiApprovalPreferences> {
		const previousMode = this.resolveMode(user);
		await this.userService.updateSettings(user.id, {
			instanceAi: { ...user.settings?.instanceAi, approvalMode },
		});
		if (previousMode !== approvalMode) {
			this.eventService.emit('assistant-approval-mode-updated', {
				user: toUserLike(user),
				from: previousMode,
				to: approvalMode,
			});
		}
		return { approvalMode };
	}
}
