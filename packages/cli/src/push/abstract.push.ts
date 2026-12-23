import type { PushMessage } from '@n8n/api-types';
import { Logger, TypedEmitter } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ErrorReporter } from 'n8n-core';
import { jsonStringify } from 'n8n-workflow';

import type { OnPushMessage, PushSession } from '@/push/types';

export interface AbstractPushEvents {
	message: OnPushMessage;
}

type PushTarget<Connection> = {
	pushRef: string;
	userId: User['id'];
	connection: Connection;
	session?: PushSession;
	expiryTimer?: NodeJS.Timeout;
};

/** `setTimeout` fires at once for a longer delay. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** User ids are UUIDs with no `:`, so two pairs never share a key. */
const connectionKey = (pushRef: string, userId: User['id']): string => `${userId}:${pushRef}`;

/**
 * Abstract class for two-way push communication.
 * Keeps track of user sessions and enables sending messages.
 *
 * @emits message when a message is received from a client
 */
@Service()
export abstract class AbstractPush<Connection> extends TypedEmitter<AbstractPushEvents> {
	/** One entry per user and push ref, so users on the same push ref never replace each other. */
	protected connections = new Map<string, PushTarget<Connection>>();

	protected abstract close(connection: Connection): void;
	protected abstract sendToOneConnection(
		connection: Connection,
		data: string,
		isBinary: boolean,
	): void;
	protected abstract ping(connection: Connection): void;

	constructor(
		protected readonly logger: Logger,
		protected readonly errorReporter: ErrorReporter,
	) {
		super();
		// Ping all connected clients every 60 seconds
		setInterval(() => this.pingAll(), 60 * 1000);
	}

	protected add(
		pushRef: string,
		userId: User['id'],
		connection: Connection,
		session?: PushSession,
	): void {
		this.logger.debug('Add editor-UI session', { pushRef });

		const key = connectionKey(pushRef, userId);
		const existing = this.connections.get(key);

		if (existing) {
			// Make sure to remove the existing connection of this user with the same ID
			clearTimeout(existing.expiryTimer);
			this.close(existing.connection);
		}

		const target: PushTarget<Connection> = { pushRef, userId, connection, session };
		this.connections.set(key, target);

		if (session) {
			// A client with a newer session connects again after the close.
			target.expiryTimer = setTimeout(
				() => this.disconnect(target),
				Math.min(session.expiresAt.getTime() - Date.now(), MAX_TIMER_DELAY_MS),
			);
		}
	}

	/**
	 * Stops the use of a connection immediately, then closes it. The close can
	 * take some time, because it waits for the client.
	 */
	private disconnect({ pushRef, userId, connection }: PushTarget<Connection>): void {
		this.remove(pushRef, userId);
		this.close(connection);
	}

	/**
	 * Closes the connections that a user opened from one browser. If the session
	 * or the connection has no browser id, the browsers can be the same, so the
	 * connection closes too. A client that still has a session connects again.
	 */
	closeSession(userId: User['id'], browserId: string | undefined): void {
		for (const target of [...this.connections.values()]) {
			const targetBrowserId = target.session?.browserId;
			if (
				target.userId === userId &&
				(browserId === undefined || targetBrowserId === undefined || targetBrowserId === browserId)
			) {
				this.disconnect(target);
			}
		}
	}

	/** Closes one connection, unless a newer connection already replaced it. */
	closeConnection(pushRef: string, userId: User['id'], connection: Connection): void {
		const target = this.connections.get(connectionKey(pushRef, userId));
		if (target?.connection === connection) this.disconnect(target);
	}

	protected onMessageReceived(pushRef: string, userId: User['id'], msg: unknown): void {
		this.logger.debug('Received message from editor-UI', { pushRef, msg });

		this.emit('message', { pushRef, userId, msg });
	}

	protected getConnection(pushRef: string, userId: User['id']): Connection | undefined {
		return this.connections.get(connectionKey(pushRef, userId))?.connection;
	}

	protected remove(pushRef: string, userId: User['id']): void {
		this.logger.debug('Removed editor-UI session', { pushRef });

		const key = connectionKey(pushRef, userId);
		clearTimeout(this.connections.get(key)?.expiryTimer);
		this.connections.delete(key);
	}

	private sendTo(
		{ type, data }: PushMessage,
		targets: Array<PushTarget<Connection>>,
		asBinary: boolean = false,
	): void {
		if (targets.length === 0) return;

		this.logger.debug(`Pushed to frontend: ${type}`, {
			dataType: type,
			pushRefs: targets.map(({ pushRef }) => pushRef).join(', '),
		});

		const stringifiedPayload = jsonStringify({ type, data }, { replaceCircularRefs: true });

		for (const { connection } of targets) {
			this.sendToOneConnection(connection, stringifiedPayload, asBinary);
		}
	}

	private pingAll(): void {
		for (const { connection } of this.connections.values()) {
			this.ping(connection);
		}
	}

	sendToAll(pushMsg: PushMessage): void {
		this.sendTo(pushMsg, [...this.connections.values()]);
	}

	sendToOne(
		pushMsg: PushMessage,
		pushRef: string,
		userId: User['id'] | undefined,
		asBinary: boolean = false,
	): void {
		const target =
			userId === undefined ? undefined : this.connections.get(connectionKey(pushRef, userId));

		if (target) {
			this.sendTo(pushMsg, [target], asBinary);
		} else {
			this.logger.debug(`The session "${pushRef}" is not registered for this user.`, { pushRef });
		}
	}

	sendToUsers(
		pushMsg: PushMessage,
		userIds: Array<User['id']>,
		options?: { excludePushRef?: string },
	): void {
		const userIdSet = new Set(userIds);
		const userTargets = [...this.connections.values()].filter(
			({ pushRef, userId }) => pushRef !== options?.excludePushRef && userIdSet.has(userId),
		);

		this.sendTo(pushMsg, userTargets);
	}

	/** Sizes of the in-memory collections, for diagnostics and tests. */
	getDiagnosticCounts(): { connections: number } {
		return { connections: this.connections.size };
	}

	closeAllConnections(): void {
		for (const { connection } of this.connections.values()) {
			// Signal the connection that we want to close it.
			// We are not removing the sessions here because it should be
			// the implementation's responsibility to do so once the connection
			// has actually closed.
			this.close(connection);
		}
	}

	hasPushRef(pushRef: string): boolean {
		return [...this.connections.values()].some((target) => target.pushRef === pushRef);
	}

	hasPushRefOfUser(pushRef: string, userId: User['id'] | undefined): boolean {
		return userId !== undefined && this.connections.has(connectionKey(pushRef, userId));
	}
}
