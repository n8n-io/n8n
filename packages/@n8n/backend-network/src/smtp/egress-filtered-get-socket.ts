import type { NodeEgressFilter } from 'n8n-workflow';
import type { Socket } from 'node:net';

import { egressFilteredSocket } from '../ssrf/egress-filtered-socket';

const SMTP_CONNECTION_TIMEOUT_MS = 2 * 60 * 1000;

/** The part of nodemailer's `getSocket` signature that the adapter uses. */
export type SmtpGetSocket = (
	options: { host?: string; port?: number | string; secure?: boolean; connectionTimeout?: number },
	onSocket: (error: Error | null, socketOptions?: { connection: Socket }) => void,
) => void;

/** nodemailer `getSocket` handler that opens the SMTP socket through the egress filter. */
export function egressFilteredGetSocket(egressFilter: NodeEgressFilter): SmtpGetSocket {
	return (options, onSocket) => {
		void egressFilteredSocket(egressFilter, {
			host: options.host || 'localhost',
			port: Number(options.port) || (options.secure ? 465 : 587),
			timeoutMs: options.connectionTimeout ?? SMTP_CONNECTION_TIMEOUT_MS,
		}).then(
			(socket) => onSocket(null, { connection: socket }),
			(error: Error) => onSocket(error),
		);
	};
}
