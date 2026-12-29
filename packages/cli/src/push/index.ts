import type { PushMessage } from '@n8n/api-types';
import { inProduction, Logger, TypedEmitter } from '@n8n/backend-common';
import type { PushSender } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { OnPubSubEvent, OnShutdown } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { toMb } from '@n8n/utils/number/bytes';
import type { Application } from 'express';
import { ServerResponse } from 'http';
import type { Server } from 'http';
import pick from 'lodash/pick';
import { InstanceSettings } from 'n8n-core';
import { Server as WSServer } from 'ws';

import { AuthService } from '@/auth/auth.service';
import { BadRequestError, InternalServerError } from '@n8n/errors';
import { EventService, MAX_PUBSUB_PAYLOAD_BYTES, Publisher } from '@n8n/backend-services';
import { routedPath } from '@/utils/request-path';

import { validateSseOrigin, validateWebSocketOrigin } from './origin-validator';
import {
	isPushResponse,
	isSSEPushRequest,
	isWebSocketPush,
	isWebSocketPushRequest,
} from './push-helpers';
import { PushConfig } from './push.config';
import { SSEPush } from './sse.push';
import {
	type OnPushMessage,
	type PushResponse,
	type SSEPushRequest,
	type WebSocketPushRequest,
} from './types';
import { WebSocketPush } from './websocket.push';

type PushEvents = {
	editorUiConnected: string;
	message: OnPushMessage;
};

/**
 * Push service for uni- or bi-directional communication with frontend clients.
 * Uses either server-sent events (SSE, unidirectional from backend --> frontend)
 * or WebSocket (bidirectional backend <--> frontend) depending on the configuration.
 *
 * @emits message when a message is received from a client
 */
@Service()
export class Push extends TypedEmitter<PushEvents> implements PushSender {
	private useWebSockets = this.config.backend === 'websocket';

	isBidirectional = this.useWebSockets;

	private backend = this.useWebSockets ? Container.get(WebSocketPush) : Container.get(SSEPush);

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
		super();
		this.logger = this.logger.scoped('push');

		if (this.useWebSockets) this.backend.on('message', (msg) => this.emit('message', msg));

		this.backend.on('ping', async () => {
			if (this.isSessionRecheckPending)
				await this.closeConnectionsOfSessionsEndedWhileDisconnected();
		});

		eventService.on('user-logged-out', async ({ user }) => await this.onUserLoggedOut(user.id));
	}

	getBackend() {
		return this.backend;
	}

	isWebSocketPath(path: string | undefined, restEndpoint: string): boolean {
		return this.useWebSockets && path === `/${restEndpoint}/push`;
	}

	/** Sets up the main express app to upgrade websocket connections */
	setupPushServer(restEndpoint: string, server: Server, app: Application) {
		if (this.useWebSockets) {
			const wsServer = new WSServer({ noServer: true });
			server.on('upgrade', (request: WebSocketPushRequest, socket, upgradeHead) => {
				if (this.isWebSocketPath(routedPath(request), restEndpoint)) {
					wsServer.handleUpgrade(request, socket, upgradeHead, (ws) => {
						request.ws = ws;

						const response = new ServerResponse(request);
						response.writeHead = (statusCode) => {
							if (statusCode > 200) ws.close();
							return response;
						};

						// @ts-expect-error `handle` isn't documented
						// eslint-disable-next-line @typescript-eslint/no-unsafe-call
						app.handle(request, response);
					});
				}
			});
		}
	}

	/** Sets up the push endpoint that the frontend connects to. */
	setupPushHandler(restEndpoint: string, app: Application) {
		app.use(
			`/${restEndpoint}/push`,

			this.authService.createAuthMiddleware({ allowSkipMFA: false }),
			(req, res) => {
				if (!isWebSocketPushRequest(req) && !isSSEPushRequest(req)) {
					throw new BadRequestError('Request is not a PushRequest');
				}
				if (!isPushResponse(res)) {
					throw new InternalServerError('Malformed response object');
				}
				return this.handleRequest(req, res);
			},
		);
	}

	handleRequest(req: SSEPushRequest | WebSocketPushRequest, res: PushResponse) {
		const {
			ws,
			query: { pushRef },
			user,
			authSession,
			headers,
		} = req;

		let connectionError = '';

		if (!pushRef) {
			connectionError = 'The query parameter "pushRef" is missing!';
		} else if (inProduction) {
			const validation = ws ? validateWebSocketOrigin(headers) : validateSseOrigin(headers);
			if (!validation.isValid) {
				this.logger.warn(
					'Origin header does NOT match the expected origin. ' +
						`(Origin: "${headers.origin}" -> "${validation.originInfo?.host || 'N/A'}", ` +
						`Expected: "${validation.rawExpectedHost}" -> "${validation.expectedHost}", ` +
						`Protocol: "${validation.expectedProtocol}")`,
					{
						headers: pick(headers, [
							'host',
							'origin',
							'x-forwarded-proto',
							'x-forwarded-host',
							'forwarded',
						]),
					},
				);
				connectionError = 'Invalid origin!';
			}
		}

		if (connectionError) {
			if (ws) {
				ws.send(connectionError);
				ws.close(1008);
				return;
			}
			throw new BadRequestError(connectionError);
		}

		const { backend } = this;

		if (isWebSocketPush(backend)) {
			if (!ws) {
				res.status(401).send('Unauthorized');
				return;
			}
			backend.add(pushRef, user.id, ws, authSession);
			void this.closeIfSessionEnded(authSession.token, () =>
				backend.closeConnection(pushRef, user.id, ws),
			);
		} else {
			const connection = { req, res };
			backend.add(pushRef, user.id, connection, authSession);
			void this.closeIfSessionEnded(authSession.token, () =>
				backend.closeConnection(pushRef, user.id, connection),
			);
		}

		this.emit('editorUiConnected', pushRef);
	}

	broadcast(pushMsg: PushMessage) {
		this.backend.sendToAll(pushMsg);
	}

	/** Returns whether a given push ref is registered. */
	hasPushRef(pushRef: string) {
		return this.backend.hasPushRef(pushRef);
	}

	/**
	 * Send a push message to a specific push ref, if it belongs to the given user.
	 *
	 * @param asBinary - Whether to send the message as a binary frames or text frames
	 */
	send(
		pushMsg: PushMessage,
		pushRef: string,
		userId: User['id'] | undefined,
		asBinary: boolean = false,
	): void {
		if (userId === undefined) {
			this.logger.debug(`Skipped "${pushMsg.type}" for session "${pushRef}" without a user.`, {
				pushRef,
			});
		} else if (this.shouldRelayViaPubSub(pushRef, userId)) {
			this.relayViaPubSub(pushMsg, pushRef, userId, asBinary);
		} else {
			this.backend.sendToOne(pushMsg, pushRef, userId, asBinary);
		}
	}

	sendToUsers(
		pushMsg: PushMessage,
		userIds: Array<User['id']>,
		options?: { excludePushRef?: string },
	) {
		this.backend.sendToUsers(pushMsg, userIds, options);
	}

	@OnShutdown()
	onShutdown() {
		this.backend.closeAllConnections();
	}

	private async closeIfSessionEnded(sessionToken: string, close: () => void) {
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

	/**
	 * Whether to relay a push message via pubsub channel to other instances,
	 * instead of pushing the message directly to the frontend.
	 *
	 * This is needed in two scenarios:
	 *
	 * In scaling mode, in single- or multi-main setup, in a manual execution, a
	 * worker has no connection to a frontend and so relays to all mains lifecycle
	 * events for manual executions. Only the main who holds the session for the
	 * execution will push to the frontend who commissioned the execution.
	 *
	 * In scaling mode, in multi-main setup, in a manual webhook execution, if
	 * the main who handles a webhook is not the main who created the webhook,
	 * the handler main relays execution lifecycle events to all mains. Only
	 * the main who holds the session for the execution will push events to
	 * the frontend who commissioned the execution.
	 */
	private shouldRelayViaPubSub(pushRef: string, userId: User['id']): boolean {
		const { isWorker, isMultiMain } = this.instanceSettings;

		return isWorker || (isMultiMain && !this.backend.hasPushRefOfUser(pushRef, userId));
	}

	@OnPubSubEvent('relay-execution-lifecycle-event', { instanceType: 'main' })
	handleRelayExecutionLifecycleEvent({
		pushRef,
		userId,
		asBinary,
		...pushMsg
	}: PushMessage & { asBinary: boolean; pushRef: string; userId?: User['id'] }): void {
		if (this.backend.hasPushRefOfUser(pushRef, userId)) {
			this.send(pushMsg, pushRef, userId, asBinary);
		}
	}

	/**
	 * Relay a push message via the `n8n.commands` pubsub channel,
	 * reducing the payload size if too large.
	 *
	 * See {@link shouldRelayViaPubSub} for more details.
	 */
	private relayViaPubSub(
		pushMsg: PushMessage,
		pushRef: string,
		userId: User['id'],
		asBinary: boolean = false,
	): void {
		const { type } = pushMsg;

		if (type === 'nodeExecuteAfterData') {
			const eventSizeBytes = new TextEncoder().encode(JSON.stringify(pushMsg.data)).length;

			if (eventSizeBytes > MAX_PUBSUB_PAYLOAD_BYTES) {
				const eventMb = toMb(eventSizeBytes);
				const maxMb = toMb(MAX_PUBSUB_PAYLOAD_BYTES);

				this.logger.warn(
					`Size of "${type}" (${eventMb} MB) exceeds max size ${maxMb} MB. Skipping...`,
				);
				// In case of nodeExecuteAfterData, we omit the message entirely. We
				// already include the amount of items in the nodeExecuteAfter message,
				// based on which the FE will construct placeholder data. The actual
				// data is then fetched at the end of the execution.
				return;
			}
		}

		void this.publisher.publishCommand({
			command: 'relay-execution-lifecycle-event',
			payload: { ...pushMsg, pushRef, userId, asBinary },
		});
	}
}
