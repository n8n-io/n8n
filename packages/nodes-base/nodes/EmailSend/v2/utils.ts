import { egressFilteredGetSocket } from '@n8n/backend-network/smtp';
import type {
	IDataObject,
	ICredentialsDecrypted,
	ICredentialTestFunctions,
	INodeCredentialTestResult,
	NodeEgressFilter,
} from 'n8n-workflow';
import { createTransport } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';

export type EmailSendOptions = {
	appendAttribution?: boolean;
	allowUnauthorizedCerts?: boolean;
	attachments?: string;
	fileAttachments?: string;
	ccEmail?: string;
	bccEmail?: string;
	replyTo?: string;
};

export function configureTransport(
	credentials: IDataObject,
	options: EmailSendOptions,
	egressFilter: NodeEgressFilter,
) {
	const connectionOptions: SMTPTransport.Options = {
		host: credentials.host as string,
		port: credentials.port as number,
		secure: credentials.secure as boolean,
		getSocket: egressFilteredGetSocket(egressFilter),
	};

	if (credentials.secure === false) {
		connectionOptions.ignoreTLS = credentials.disableStartTls as boolean;
	}

	if (typeof credentials.hostName === 'string' && credentials.hostName) {
		connectionOptions.name = credentials.hostName;
	}

	if (credentials.user || credentials.password) {
		connectionOptions.auth = {
			user: credentials.user as string,
			pass: credentials.password as string,
		};
	}

	if (options.allowUnauthorizedCerts === true) {
		connectionOptions.tls = {
			rejectUnauthorized: false,
		};
	}

	return createTransport(connectionOptions, {
		disableFileAccess: true,
		disableUrlAccess: true,
	});
}

/**
 * When every address of a host fails, Node.js throws an `AggregateError` with an
 * empty message and keeps the cause for each address in `errors`.
 */
function describeConnectionError(error: Error): string {
	if (error instanceof AggregateError && !error.message) {
		return error.errors.map((cause: Error) => cause.message).join('; ');
	}

	return error.message;
}

export async function smtpConnectionTest(
	this: ICredentialTestFunctions,
	credential: ICredentialsDecrypted,
): Promise<INodeCredentialTestResult> {
	const credentials = credential.data!;
	const transporter = configureTransport(credentials, {}, this.helpers.getSecureEgressFilter());
	try {
		await transporter.verify();
		return {
			status: 'OK',
			message: 'Connection successful!',
		};
	} catch (error) {
		return {
			status: 'Error',
			message: describeConnectionError(error),
		};
	} finally {
		transporter.close();
	}
}
