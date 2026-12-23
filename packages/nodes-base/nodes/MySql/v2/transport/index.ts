import { formatPemBlock } from '@n8n/utils/format-pem-block';
import { LOCALHOST } from '@utils/constants';
import mysql2 from 'mysql2/promise';
import type {
	ICredentialTestFunctions,
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
} from 'n8n-workflow';
import { createServer, type AddressInfo } from 'node:net';

import type { Mysql2Pool, MysqlNodeCredentials } from '../helpers/interfaces';

export async function createPool(
	this: IExecuteFunctions | ICredentialTestFunctions | ILoadOptionsFunctions,
	credentials: MysqlNodeCredentials,
	options?: IDataObject,
): Promise<Mysql2Pool> {
	const connectionOptions: mysql2.ConnectionOptions = {
		host: credentials.host,
		port: credentials.port,
		database: credentials.database,
		user: credentials.user,
		password: credentials.password,
		multipleStatements: true,
		// Write values in a form that every SQL mode reads the same way
		noBackslashEscapes: true,
		supportBigNumbers: true,
		decimalNumbers: false,
	};

	if (credentials.ssl) {
		connectionOptions.ssl = {};

		if (credentials.caCertificate) {
			connectionOptions.ssl.ca = formatPemBlock(credentials.caCertificate);
		}

		if (credentials.clientCertificate || credentials.clientPrivateKey) {
			connectionOptions.ssl.cert = formatPemBlock(credentials.clientCertificate);
			connectionOptions.ssl.key = formatPemBlock(credentials.clientPrivateKey);
		}
	} else {
		// MySQL 8 needs the server's RSA key to sign in with caching_sha2_password when SSL is off
		connectionOptions.allowPublicKeyRetrieval = true;
	}

	if (options?.nodeVersion && (options.nodeVersion as number) >= 2.1) {
		connectionOptions.dateStrings = true;
	}

	if (options?.connectionLimit) {
		connectionOptions.connectionLimit = options.connectionLimit as number;
	}

	const optionMs = Number(options?.connectionTimeout ?? 0) * 1000;
	const connectTimeoutMs =
		optionMs > 0 && Number.isFinite(optionMs) ? optionMs : credentials.connectTimeout;

	if (connectTimeoutMs) {
		connectionOptions.connectTimeout = connectTimeoutMs;
	}

	if (options?.largeNumbersOutput === 'text') {
		connectionOptions.bigNumberStrings = true;
	}

	if (options?.decimalNumbers === true) {
		connectionOptions.decimalNumbers = true;
	}

	if (!credentials.sshTunnel) {
		return mysql2.createPool(connectionOptions);
	} else {
		if (credentials.sshAuthenticateWith === 'privateKey' && credentials.privateKey) {
			credentials.privateKey = formatPemBlock(credentials.privateKey);
		}

		const abortController = new AbortController();
		const sshClient = await this.helpers.getSSHClient(credentials, abortController);

		// Find a free TCP port
		const localPort = await new Promise<number>((resolve) => {
			const tempServer = createServer();
			tempServer.listen(0, LOCALHOST, () => {
				resolve((tempServer.address() as AddressInfo).port);
				tempServer.close();
			});
		});

		const stream = await new Promise((resolve, reject) => {
			sshClient.forwardOut(
				LOCALHOST,
				localPort,
				credentials.host,
				credentials.port,
				(err, clientChannel) => {
					if (err) return reject(err);
					clientChannel.on('close', () => abortController.abort());
					resolve(clientChannel);
				},
			);
		}).catch((error) => {
			abortController.abort();
			throw error;
		});

		return mysql2.createPool({
			...connectionOptions,
			stream,
		});
	}
}
