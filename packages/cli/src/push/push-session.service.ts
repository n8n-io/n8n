import { Logger } from '@n8n/backend-common';
import { EventService, Publisher } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { InstanceSettings } from 'n8n-core';

import { AuthService } from '@/auth/auth.service';

import { getPushBackend } from './push-helpers';
import { PushConfig } from './push.config';

@Service()
export class PushSessionService {
	private readonly backend = getPushBackend(this.config);

	private isSessionRecheckRunning = false;

	private isSessionRecheckPending = false;

	constructor(
		private readonly config: PushConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly logger: Logger,
		private readonly authService: AuthService,
		private readonly publisher: Publisher,
		eventService: EventService,
	) {
		this.logger = this.logger.scoped('push');

		this.backend.on('ping', async () => {
			if (this.isSessionRecheckPending)
				await this.closeConnectionsOfSessionsEndedWhileDisconnected();
		});

		eventService.on('user-logged-out', async ({ user }) => await this.onUserLoggedOut(user.id));
	}

	async closeIfSessionEnded(sessionToken: string, close: () => void) {
		try {
			if (await this.authService.hasSessionEnded(sessionToken)) close();
		} catch (error) {
			this.logger.warn('Could not check the session of a push connection', {
				error: ensureError(error).message,
			});
			close();
		}
	}

	private async onUserLoggedOut(userId: User['id']) {
		this.backend.closeConnectionsOfUser(userId);

		if (!this.instanceSettings.isMultiMain) return;

		try {
			await this.publisher.publishCommand({
				command: 'close-push-connections',
				payload: { userId },
			});
		} catch (error) {
			this.logger.warn('Could not tell the other mains to close push connections', {
				error: ensureError(error).message,
			});
		}
	}

	@OnPubSubEvent('close-push-connections', { instanceType: 'main' })
	handleClosePushConnections({ userId }: { userId: User['id'] }) {
		this.backend.closeConnectionsOfUser(userId);
	}

	@OnPubSubEvent('pubsub-reconnected', { instanceType: 'main' })
	async closeConnectionsOfSessionsEndedWhileDisconnected() {
		if (!this.instanceSettings.isMultiMain) return;

		if (this.isSessionRecheckRunning) {
			this.isSessionRecheckPending = true;
			return;
		}

		this.isSessionRecheckRunning = true;
		this.isSessionRecheckPending = false;
		try {
			await this.backend.closeConnectionsOfEndedSessions(
				async (sessionTokens) => await this.authService.findEndedSessions(sessionTokens),
			);
		} catch (error) {
			this.isSessionRecheckPending = true;
			this.logger.warn('Could not recheck the sessions of the open push connections', {
				error: ensureError(error).message,
			});
		} finally {
			this.isSessionRecheckRunning = false;
		}
	}
}
