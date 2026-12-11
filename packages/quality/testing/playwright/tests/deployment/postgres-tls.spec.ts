import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import { createUntrustedCa } from 'n8n-containers';
import { N8NStartupError } from 'n8n-containers/services/n8n';
import type { N8NStack } from 'n8n-containers/stack';
import { TEST_CONTAINER_IMAGES } from 'n8n-containers/test-containers';

import { assertN8nImage, runDeploymentCell } from './probe';

type StackContainer = N8NStack['containers'][number];

const UNTRUSTED_CA_PATH = '/tmp/postgres-untrusted-ca.crt';

interface PostgresTlsStackInfo {
	username: string;
	caCertPem: string;
	n8nCaCertPath: string;
	requireTls: boolean;
}

interface ContainerPostgresSslConfig {
	dbType: string | null;
	sslEnabled: string | null;
	sslRejectUnauthorized: string | null;
	sslCaFile: string | null;
	hasInlineSslCa: boolean;
	caFileContent: string | null;
}

interface PgStatSslRow {
	pid: number;
	usename: string;
	clientAddr: string;
	ssl: boolean;
	version: string;
	cipher: string;
	bits: number;
}

interface PgHbaRule {
	type: string;
	authMethod: string;
}

interface UntrustedStartupAttempt {
	started: boolean;
	error: unknown;
	combinedOutput: string;
}

const READ_SSL_CONFIG_SCRIPT = `
const fs = require('node:fs');
const sslCaFile = process.env.DB_POSTGRESDB_SSL_CA_FILE ?? null;
let caFileContent = null;
if (sslCaFile) {
	try {
		caFileContent = fs.readFileSync(sslCaFile, 'utf8').trim();
	} catch {
		caFileContent = null;
	}
}
process.stdout.write(JSON.stringify({
	dbType: process.env.DB_TYPE ?? null,
	sslEnabled: process.env.DB_POSTGRESDB_SSL_ENABLED ?? null,
	sslRejectUnauthorized: process.env.DB_POSTGRESDB_SSL_REJECT_UNAUTHORIZED ?? null,
	sslCaFile,
	hasInlineSslCa: Object.hasOwn(process.env, 'DB_POSTGRESDB_SSL_CA'),
	caFileContent,
}));
`;

function requireMainContainer(stack: N8NStack): StackContainer {
	const main = stack.findContainers(/-n8n(-main-1)?$/)[0];
	if (!main) {
		throw new Error('Expected a main n8n container in the stack');
	}
	return main;
}

function readPostgresTlsStackInfo(stack: N8NStack): PostgresTlsStackInfo {
	const meta = stack.serviceResults.postgres?.meta;
	if (!isRecord(meta) || typeof meta.username !== 'string' || !isRecord(meta.tls)) {
		throw new Error('Expected PostgreSQL service metadata with TLS configuration in the stack');
	}
	const { tls } = meta;
	if (
		typeof tls.caCertPem !== 'string' ||
		typeof tls.n8nCaCertPath !== 'string' ||
		typeof tls.requireTls !== 'boolean'
	) {
		throw new Error(
			'Expected complete PostgreSQL TLS metadata (caCertPem, n8nCaCertPath, requireTls)',
		);
	}
	return {
		username: meta.username,
		caCertPem: tls.caCertPem.trim(),
		n8nCaCertPath: tls.n8nCaCertPath,
		requireTls: tls.requireTls,
	};
}

async function readContainerPostgresSslConfig(
	container: StackContainer,
): Promise<ContainerPostgresSslConfig> {
	const result = await container.exec(['node', '-e', READ_SSL_CONFIG_SCRIPT]);
	if (result.exitCode !== 0) {
		throw new Error(
			`Failed to read PostgreSQL SSL config from ${container.getName()}: ${result.output}`,
		);
	}
	const parsed: unknown = JSON.parse(result.stdout);
	if (!isRecord(parsed)) {
		throw new Error(`Unexpected SSL config probe output: ${result.stdout.slice(0, 400)}`);
	}
	return {
		dbType: typeof parsed.dbType === 'string' ? parsed.dbType : null,
		sslEnabled: typeof parsed.sslEnabled === 'string' ? parsed.sslEnabled : null,
		sslRejectUnauthorized:
			typeof parsed.sslRejectUnauthorized === 'string' ? parsed.sslRejectUnauthorized : null,
		sslCaFile: typeof parsed.sslCaFile === 'string' ? parsed.sslCaFile : null,
		hasInlineSslCa: parsed.hasInlineSslCa === true,
		caFileContent: typeof parsed.caFileContent === 'string' ? parsed.caFileContent : null,
	};
}

function parsePgStatSslRows(raw: string): PgStatSslRow[] {
	return raw
		.trim()
		.split('\n')
		.filter((line) => line.length > 0)
		.map((line) => {
			const [
				pidRaw,
				usename = '',
				clientAddr = '',
				sslRaw = '',
				version = '',
				cipher = '',
				bitsRaw,
			] = line.split('\t');
			return {
				pid: Number.parseInt(pidRaw ?? '', 10),
				usename,
				clientAddr,
				ssl: sslRaw === 't' || sslRaw === 'true',
				version,
				cipher,
				bits: Number.parseInt(bitsRaw ?? '0', 10),
			};
		});
}

function parsePgHbaRules(raw: string): PgHbaRule[] {
	return raw
		.trim()
		.split('\n')
		.filter((line) => line.length > 0)
		.map((line) => {
			const [type = '', authMethod = ''] = line.split('\t');
			return { type, authMethod };
		});
}

async function attemptUntrustedCaStartup(stack: N8NStack): Promise<UntrustedStartupAttempt> {
	try {
		await stack.replaceN8N({
			image: TEST_CONTAINER_IMAGES.n8n,
			env: {
				DB_POSTGRESDB_SSL_CA_FILE: UNTRUSTED_CA_PATH,
				DB_STARTUP_CONNECT_MAX_RETRIES: '0',
			},
			abortOnContainerExit: true,
		});
		return { started: true, error: null, combinedOutput: '' };
	} catch (error: unknown) {
		const parts: string[] = [];
		if (error instanceof Error) {
			parts.push(error.message);
		}
		if (error instanceof N8NStartupError) {
			parts.push(...Object.values(error.diagnostics.logs));
		}
		return {
			started: false,
			error,
			combinedOutput: parts.filter((part) => part.length > 0).join('\n'),
		};
	}
}

test(
	'PostgreSQL verified TLS',
	{
		tag: '@cell:ENV-14',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		const untrustedCa = createUntrustedCa();

		try {
			await runDeploymentCell({
				stack: {
					postgres: true,
					postgresTls: true,
					files: [
						{
							target: UNTRUSTED_CA_PATH,
							content: untrustedCa.caCertPem.trim(),
						},
					],
				},
				probe: async ({ probe }) => {
					const webhook = await probe.runWebhook();
					const execution = await probe.readExecution(webhook.workflowId);
					return { webhook, execution };
				},
				check: async ({ stack, probeOutput }) => {
					assertN8nImage(stack);

					expect(
						stack.serviceResults.postgres,
						'Expected a PostgreSQL container in the stack',
					).toBeDefined();
					const postgresInfo = readPostgresTlsStackInfo(stack);
					expect(
						postgresInfo.requireTls,
						'Expected PostgreSQL TLS fixture to require TLS on TCP connections',
					).toBe(true);

					const main = requireMainContainer(stack);
					const sslConfig = await readContainerPostgresSslConfig(main);
					expect(sslConfig.dbType, 'Expected DB_TYPE to be postgresdb').toBe('postgresdb');
					expect(sslConfig.sslEnabled, 'Expected DB_POSTGRESDB_SSL_ENABLED to be true').toBe(
						'true',
					);
					expect(
						sslConfig.sslRejectUnauthorized,
						'Expected DB_POSTGRESDB_SSL_REJECT_UNAUTHORIZED to be true',
					).toBe('true');
					expect(
						sslConfig.sslCaFile,
						'Expected DB_POSTGRESDB_SSL_CA_FILE to point to the mounted private CA file',
					).toBe(postgresInfo.n8nCaCertPath);
					expect(
						sslConfig.hasInlineSslCa,
						'Expected DB_POSTGRESDB_SSL_CA not to override DB_POSTGRESDB_SSL_CA_FILE',
					).toBe(false);
					expect(
						sslConfig.caFileContent,
						'Expected mounted CA file in n8n container to match the PostgreSQL private CA',
					).toBe(postgresInfo.caCertPem);

					const pgSslSetting = (await stack.services.postgres.exec('SHOW ssl;')).trim();
					expect(pgSslSetting, 'Expected PostgreSQL server to run with ssl=on').toBe('on');

					const hbaRules = parsePgHbaRules(
						await stack.services.postgres.exec(
							'SELECT type, auth_method FROM pg_hba_file_rules WHERE error IS NULL;',
						),
					);
					expect(
						hbaRules,
						'Expected PostgreSQL pg_hba.conf to require hostssl and reject non-TLS TCP connections',
					).toEqual(
						expect.arrayContaining([
							{ type: 'hostssl', authMethod: 'scram-sha-256' },
							{ type: 'hostnossl', authMethod: 'reject' },
						]),
					);

					const sslRows = parsePgStatSslRows(
						await stack.services.postgres.exec(`
							SELECT a.pid,
							       a.usename,
							       COALESCE(host(a.client_addr), ''),
							       s.ssl,
							       COALESCE(s.version, ''),
							       COALESCE(s.cipher, ''),
							       COALESCE(s.bits, 0)
							FROM pg_stat_activity a
							JOIN pg_stat_ssl s ON a.pid = s.pid
							WHERE a.backend_type = 'client backend'
							  AND a.pid <> pg_backend_pid()
							  AND a.datname = current_database();
						`),
					);
					const tcpConnections = sslRows.filter((row) => row.clientAddr !== '');
					expect(
						tcpConnections.length,
						`Expected active n8n TCP connections in pg_stat_ssl, got: ${JSON.stringify(sslRows)}`,
					).toBeGreaterThan(0);

					const n8nConnections = tcpConnections.filter(
						(row) => row.usename === postgresInfo.username,
					);
					expect(
						n8nConnections.length,
						`Expected active pg_stat_ssl connections for "${postgresInfo.username}", got: ${JSON.stringify(tcpConnections)}`,
					).toBeGreaterThan(0);

					for (const connection of tcpConnections) {
						expect(
							connection.pid,
							`Expected valid backend PID in pg_stat_ssl row: ${JSON.stringify(connection)}`,
						).toBeGreaterThan(0);
						expect(
							connection.ssl,
							`Expected TCP connection pid=${connection.pid} (${connection.usename}@${connection.clientAddr}) to use SSL`,
						).toBe(true);
						expect(
							connection.version,
							`Expected TCP connection pid=${connection.pid} to negotiate TLS 1.2 or 1.3, got "${connection.version}"`,
						).toMatch(/^TLSv1\.[23]$/);
						expect(
							connection.cipher,
							`Expected TCP connection pid=${connection.pid} to negotiate a TLS cipher`,
						).not.toBe('');
						expect(
							connection.bits,
							`Expected TCP connection pid=${connection.pid} to negotiate >= 128-bit encryption`,
						).toBeGreaterThanOrEqual(128);
					}

					const { workflowId } = probeOutput.webhook;
					const { executionId } = probeOutput.execution;
					expect(workflowId, `Unexpected workflowId: ${workflowId}`).toMatch(/^[A-Za-z0-9_-]+$/);
					expect(executionId, `Unexpected executionId: ${executionId}`).toMatch(/^[A-Za-z0-9_-]+$/);

					const migrationsRaw = (
						await stack.services.postgres.exec('SELECT COUNT(*)::int FROM migrations;')
					).trim();
					expect(
						migrationsRaw,
						`Expected PostgreSQL migrations table to return a row count, got: ${migrationsRaw}`,
					).toMatch(/^\d+$/);
					expect(
						Number.parseInt(migrationsRaw, 10),
						'Expected n8n to run migrations in PostgreSQL over verified TLS',
					).toBeGreaterThan(0);

					const executionStatus = (
						await stack.services.postgres.exec(
							`SELECT status FROM execution_entity WHERE id::text = '${executionId}' AND "workflowId" = '${workflowId}' AND finished = true;`,
						)
					).trim();
					expect(
						executionStatus,
						`Expected finished execution ${executionId} for workflow ${workflowId} in PostgreSQL`,
					).toBe('success');

					expect(
						untrustedCa.caCertPem.trim(),
						'Expected untrusted CA certificate to differ from the PostgreSQL server CA',
					).not.toBe(postgresInfo.caCertPem);

					const untrustedAttempt = await attemptUntrustedCaStartup(stack);
					expect(
						untrustedAttempt.started,
						'Expected n8n startup to fail when given an untrusted PostgreSQL CA',
					).toBe(false);
					expect(
						untrustedAttempt.error,
						'Expected n8n startup with an untrusted CA to throw N8NStartupError',
					).toBeInstanceOf(N8NStartupError);
					expect(
						untrustedAttempt.combinedOutput,
						`Expected n8n startup logs to report a database initialization error, got:\n${untrustedAttempt.combinedOutput.slice(0, 1200)}`,
					).toContain('There was an error initializing DB');
					expect(
						untrustedAttempt.combinedOutput,
						`Expected n8n startup logs to report TLS certificate verification failure, got:\n${untrustedAttempt.combinedOutput.slice(0, 1200)}`,
					).toMatch(
						/self[- ]signed certificate|unable to verify the first certificate|unable to get local issuer certificate/i,
					);
				},
			});
		} finally {
			untrustedCa.cleanup();
		}
	},
);
