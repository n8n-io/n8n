import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import { CUSTOM_CERTIFICATES_CONTAINER_DIR } from 'n8n-containers';
import type { N8NStack } from 'n8n-containers/stack';
import { TEST_CONTAINER_IMAGES } from 'n8n-containers/test-containers';
import { nanoid } from 'nanoid';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';

import {
	assertN8nImage,
	DeploymentProbe,
	type ReadExecutionResult,
	runDeploymentCell,
} from './probe';

type StackContainer = N8NStack['containers'][number];

const CUSTOM_CA_ENTRYPOINT_LOG = `Trusting custom certificates from ${CUSTOM_CERTIFICATES_CONTAINER_DIR}.`;
const HASH_SYMLINK_PATTERN = /^[0-9a-f]{8}\.\d+$/;
const TLS_CERT_ERROR_PATTERN =
	/self[- ]signed certificate|unable to verify the first certificate|unable to get local issuer certificate|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|DEPTH_ZERO_SELF_SIGNED_CERT/i;

interface ContainerMountInspection {
	mounted: boolean;
	rw: boolean;
}

interface CustomCaRuntimeState {
	customCertDirExists: boolean;
	pemFiles: Array<{ name: string; content: string }>;
	hashSymlinks: Array<{ name: string; target: string }>;
	n8nPid: number | null;
	sslCertDir: string | null;
	nodeOptions: string | null;
	nodeExtraCaCerts: string | null;
	nodeTlsRejectUnauthorized: string | null;
}

interface HttpsRequestAttempt {
	workflowId: string;
	webhookPath: string;
	status: number;
	ok: boolean;
	responseBody: unknown;
	responseText: string;
}

interface FailedExecutionDetails {
	executionId: string;
	status: string;
	errorSummary: string;
}

interface CustomCaProbeOutput {
	targetUrl: string;
	attempt: HttpsRequestAttempt;
	execution: ReadExecutionResult;
}

const CUSTOM_CA_RUNTIME_PROBE_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');

const certsDir = ${JSON.stringify(CUSTOM_CERTIFICATES_CONTAINER_DIR)};
const customCertDirExists = fs.existsSync(certsDir) && fs.statSync(certsDir).isDirectory();
const pemFiles = [];
const hashSymlinks = [];

if (customCertDirExists) {
	for (const entry of fs.readdirSync(certsDir, { withFileTypes: true })) {
		const fullPath = path.join(certsDir, entry.name);
		if (entry.isSymbolicLink() && /^[0-9a-f]{8}\\.\\d+$/.test(entry.name)) {
			hashSymlinks.push({ name: entry.name, target: fs.readlinkSync(fullPath) });
		} else if (entry.isFile() && entry.name.endsWith('.pem')) {
			pemFiles.push({ name: entry.name, content: fs.readFileSync(fullPath, 'utf8').trim() });
		}
	}
}

function readEnviron(pid) {
	const raw = fs.readFileSync('/proc/' + pid + '/environ', 'utf8');
	const map = {};
	for (const entry of raw.split('\\0')) {
		const sep = entry.indexOf('=');
		if (sep > 0) {
			map[entry.slice(0, sep)] = entry.slice(sep + 1);
		}
	}
	return map;
}

let n8nPid = null;
let envMap = {};
for (const entry of fs.readdirSync('/proc')) {
	if (!/^\\d+$/.test(entry)) continue;
	const pid = Number.parseInt(entry, 10);
	if (pid === 1 || pid === process.pid) continue;
	try {
		const status = fs.readFileSync('/proc/' + pid + '/status', 'utf8');
		const ppidLine = status.split('\\n').find((line) => line.startsWith('PPid:'));
		const ppid = ppidLine ? Number.parseInt(ppidLine.trim().split(/\\s+/)[1], 10) : -1;
		if (ppid !== 1) continue;
		const exe = fs.readlinkSync('/proc/' + pid + '/exe');
		if (!exe.endsWith('/node')) continue;
		n8nPid = pid;
		envMap = readEnviron(pid);
		break;
	} catch {
		// Process exited or unreadable; continue scanning.
	}
}

process.stdout.write(JSON.stringify({
	customCertDirExists,
	pemFiles,
	hashSymlinks,
	n8nPid,
	sslCertDir: envMap.SSL_CERT_DIR ?? null,
	nodeOptions: envMap.NODE_OPTIONS ?? null,
	nodeExtraCaCerts: envMap.NODE_EXTRA_CA_CERTS ?? null,
	nodeTlsRejectUnauthorized: envMap.NODE_TLS_REJECT_UNAUTHORIZED ?? null,
}));
`;

function requireMainContainer(stack: N8NStack): StackContainer {
	const main = stack.findContainers(/-n8n(-main-1)?$/)[0];
	if (!main) {
		throw new Error('Expected a main n8n container in the stack');
	}
	return main;
}

function requireTlsProxy(stack: N8NStack): NonNullable<N8NStack['tlsProxy']> {
	if (!stack.tlsProxy) {
		throw new Error('Expected stack.tlsProxy to be active');
	}
	return stack.tlsProxy;
}

function inspectContainerCustomCaMount(containerId: string): ContainerMountInspection {
	const raw = execFileSync('docker', ['inspect', containerId], { encoding: 'utf8' });
	const parsed: unknown = JSON.parse(raw);
	const entry = Array.isArray(parsed) ? parsed[0] : null;
	if (!isRecord(entry)) {
		throw new Error(`docker inspect returned no container entry for ${containerId}`);
	}

	const mounts = Array.isArray(entry.Mounts) ? entry.Mounts : [];
	for (const mount of mounts) {
		if (!isRecord(mount)) continue;
		if (mount.Destination === CUSTOM_CERTIFICATES_CONTAINER_DIR) {
			return { mounted: true, rw: mount.RW === true };
		}
	}

	return { mounted: false, rw: false };
}

async function probeCustomCaRuntime(container: StackContainer): Promise<CustomCaRuntimeState> {
	const result = await container.exec(['node', '-e', CUSTOM_CA_RUNTIME_PROBE_SCRIPT]);
	if (result.exitCode !== 0) {
		throw new Error(`Custom CA runtime probe failed on ${container.getName()}: ${result.output}`);
	}

	const parsed: unknown = JSON.parse(result.stdout);
	if (!isRecord(parsed)) {
		throw new Error(
			`Unexpected custom CA runtime probe output on ${container.getName()}: ${result.output}`,
		);
	}

	const pemFiles = Array.isArray(parsed.pemFiles)
		? parsed.pemFiles
				.filter(
					(entry): entry is { name: string; content: string } =>
						isRecord(entry) && typeof entry.name === 'string' && typeof entry.content === 'string',
				)
				.map((entry) => ({ name: entry.name, content: entry.content }))
		: [];

	const hashSymlinks = Array.isArray(parsed.hashSymlinks)
		? parsed.hashSymlinks
				.filter(
					(entry): entry is { name: string; target: string } =>
						isRecord(entry) && typeof entry.name === 'string' && typeof entry.target === 'string',
				)
				.map((entry) => ({ name: entry.name, target: entry.target }))
		: [];

	return {
		customCertDirExists: parsed.customCertDirExists === true,
		pemFiles,
		hashSymlinks,
		n8nPid: typeof parsed.n8nPid === 'number' ? parsed.n8nPid : null,
		sslCertDir: typeof parsed.sslCertDir === 'string' ? parsed.sslCertDir : null,
		nodeOptions: typeof parsed.nodeOptions === 'string' ? parsed.nodeOptions : null,
		nodeExtraCaCerts: typeof parsed.nodeExtraCaCerts === 'string' ? parsed.nodeExtraCaCerts : null,
		nodeTlsRejectUnauthorized:
			typeof parsed.nodeTlsRejectUnauthorized === 'string'
				? parsed.nodeTlsRejectUnauthorized
				: null,
	};
}

async function readContainerLogs(container: StackContainer): Promise<string> {
	const stream = await container.logs();
	const chunks: Buffer[] = [];
	await new Promise<void>((resolve) => {
		const timer = setTimeout(() => {
			stream.destroy();
			resolve();
		}, 1_500);
		stream.on('data', (chunk: Buffer | string) => {
			chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
		});
		stream.on('end', () => {
			clearTimeout(timer);
			resolve();
		});
		stream.on('error', () => {
			clearTimeout(timer);
			resolve();
		});
	});
	return Buffer.concat(chunks).toString('utf8');
}

function collectErrorStrings(value: unknown, visited = new WeakSet<object>(), depth = 0): string[] {
	if (depth > 8 || value === null || value === undefined) return [];
	if (typeof value === 'string') return value.trim().length > 0 ? [value.trim()] : [];
	if (typeof value !== 'object') return [];
	if (visited.has(value)) return [];
	visited.add(value);

	if (Array.isArray(value)) {
		return value.flatMap((entry) => collectErrorStrings(entry, visited, depth + 1));
	}
	if (!isRecord(value)) return [];

	const collected: string[] = [];
	for (const key of ['name', 'code', 'message', 'description', 'cause', 'error', 'context']) {
		if (key in value) {
			collected.push(...collectErrorStrings(value[key], visited, depth + 1));
		}
	}
	return collected;
}

function extractFirstNodeJson(
	runData: Record<string, unknown>,
	nodeName: string,
): Record<string, unknown> | null {
	const nodeRuns = runData[nodeName];
	if (!Array.isArray(nodeRuns) || !isRecord(nodeRuns[0])) return null;
	const data = isRecord(nodeRuns[0].data) ? nodeRuns[0].data : null;
	const main = data && Array.isArray(data.main) ? data.main : null;
	const firstBranch = main && Array.isArray(main[0]) ? main[0] : null;
	const firstItem = firstBranch && isRecord(firstBranch[0]) ? firstBranch[0] : null;
	return firstItem && isRecord(firstItem.json) ? firstItem.json : null;
}

async function readFailedExecutionDetails(
	probe: DeploymentProbe,
	workflowId: string,
): Promise<FailedExecutionDetails> {
	const settled = await probe.readSettledExecution(workflowId);
	const httpRuns = Array.isArray(settled.runData['HTTP Request'])
		? settled.runData['HTTP Request']
		: [];
	const firstHttpRun = isRecord(httpRuns[0]) ? httpRuns[0] : null;

	const errorParts = [
		...collectErrorStrings(settled.error),
		...collectErrorStrings(firstHttpRun?.error),
	];

	return {
		executionId: settled.executionId,
		status: settled.status,
		errorSummary: Array.from(new Set(errorParts)).join(' | '),
	};
}

async function executeHttpsRequestWorkflow(
	probe: DeploymentProbe,
	targetUrl: string,
): Promise<HttpsRequestAttempt> {
	const token = nanoid(10);
	const webhookId = nanoid(12);
	const webhookPath = `probe-custom-ca-${nanoid(8).toLowerCase()}`;

	const { id: workflowId, versionId } = await probe.createWorkflow({
		name: `Deployment Probe Custom CA (${token})`,
		active: false,
		nodes: [
			{
				id: 'webhook',
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				position: [0, 0],
				webhookId,
				parameters: {
					httpMethod: 'GET',
					path: webhookPath,
					responseMode: 'lastNode',
					responseData: 'firstEntryJson',
					options: {},
				},
			},
			{
				id: 'http-request',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4.2,
				position: [220, 0],
				parameters: {
					method: 'GET',
					url: targetUrl,
					authentication: 'none',
					options: {
						allowUnauthorizedCerts: false,
					},
				},
			},
		],
		connections: {
			Webhook: { main: [[{ node: 'HTTP Request', type: 'main', index: 0 }]] },
		},
		settings: { executionOrder: 'v1' },
	});

	await probe.activateWorkflow(workflowId, versionId);

	const response = await probe.triggerWebhook(webhookPath);
	const responseText = await response.text();
	let responseBody: unknown = null;
	try {
		responseBody = JSON.parse(responseText);
	} catch {
		responseBody = null;
	}

	return {
		workflowId,
		webhookPath,
		status: response.status(),
		ok: response.ok(),
		responseBody,
		responseText,
	};
}

async function runTrustedHttpsRequest(
	probe: DeploymentProbe,
	targetUrl: string,
): Promise<CustomCaProbeOutput> {
	const attempt = await executeHttpsRequestWorkflow(probe, targetUrl);
	if (!attempt.ok) {
		const failure = await readFailedExecutionDetails(probe, attempt.workflowId).catch(() => null);
		const detail = failure?.errorSummary ? ` Execution error: ${failure.errorSummary}` : '';
		throw new Error(
			`HTTPS Request workflow failed (${attempt.status}): ${attempt.responseText.slice(0, 400)}.${detail}`,
		);
	}

	const execution = await probe.readExecution(attempt.workflowId);
	return { targetUrl, attempt, execution };
}

async function runUntrustedControl(
	baseUrl: string,
	targetUrl: string,
): Promise<{ attempt: HttpsRequestAttempt; execution: FailedExecutionDetails }> {
	const controlProbe = await DeploymentProbe.create(baseUrl);
	try {
		await controlProbe.signIn();
		const attempt = await executeHttpsRequestWorkflow(controlProbe, targetUrl);
		const execution = await readFailedExecutionDetails(controlProbe, attempt.workflowId);
		return { attempt, execution };
	} finally {
		await controlProbe.dispose();
	}
}

test(
	'Custom CA certificate trust via /opt/custom-certificates',
	{
		tag: '@cell:PLT-02',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		await runDeploymentCell<CustomCaProbeOutput>({
			stack: {
				tlsProxy: {
					mountCaCert: true,
				},
			},
			probe: async ({ stack, probe }) => {
				const tlsProxy = requireTlsProxy(stack);
				const targetUrl = tlsProxy.internalEndpoint('/custom-ca-check');
				return await runTrustedHttpsRequest(probe, targetUrl);
			},
			check: async ({ stack, probe, probeOutput }) => {
				assertN8nImage(stack);

				const tlsProxy = requireTlsProxy(stack);
				expect(
					tlsProxy.mountCaCert,
					'Expected stack.tlsProxy to mount its private CA into /opt/custom-certificates',
				).toBe(true);
				expect(probeOutput.targetUrl, 'Expected HTTP Request target URL to use HTTPS').toMatch(
					/^https:\/\//,
				);

				const caCert = new X509Certificate(tlsProxy.caCertPem);
				const serverCert = new X509Certificate(tlsProxy.serverCertPem);
				expect(caCert.ca, 'Expected tlsProxy CA certificate to be a CA').toBe(true);
				expect(
					serverCert.checkIssued(caCert),
					'Expected tlsProxy server certificate to be issued by the private CA',
				).toBe(true);
				expect(
					serverCert.verify(caCert.publicKey),
					'Expected tlsProxy server certificate signature to verify against the private CA',
				).toBe(true);

				const main = requireMainContainer(stack);
				const mountBefore = inspectContainerCustomCaMount(main.getId());
				expect(
					mountBefore,
					`Expected ${CUSTOM_CERTIFICATES_CONTAINER_DIR} to be bind-mounted read-write on the n8n container`,
				).toEqual({ mounted: true, rw: true });

				const mainName = main.getName().replace(/^\//, '');
				const startupLogs =
					stack.startupDiagnostics.logs[mainName] || (await readContainerLogs(main));
				expect(
					startupLogs,
					`Expected n8n startup logs to confirm docker-entrypoint.sh loaded ${CUSTOM_CERTIFICATES_CONTAINER_DIR}`,
				).toContain(CUSTOM_CA_ENTRYPOINT_LOG);

				const runtimeWithCa = await probeCustomCaRuntime(main);
				expect(
					runtimeWithCa.customCertDirExists,
					`Expected ${CUSTOM_CERTIFICATES_CONTAINER_DIR} to exist inside the n8n container`,
				).toBe(true);
				expect(
					runtimeWithCa.pemFiles.map((file) => file.content),
					`Expected ${CUSTOM_CERTIFICATES_CONTAINER_DIR} to contain the private CA PEM`,
				).toContain(tlsProxy.caCertPem.trim());

				const mountedPemNames = new Set(runtimeWithCa.pemFiles.map((file) => file.name));
				expect(
					runtimeWithCa.hashSymlinks.length,
					`Expected c_rehash to create at least one subject-hash symlink in ${CUSTOM_CERTIFICATES_CONTAINER_DIR}`,
				).toBeGreaterThan(0);
				expect(
					runtimeWithCa.hashSymlinks.some(
						(link) => HASH_SYMLINK_PATTERN.test(link.name) && mountedPemNames.has(link.target),
					),
					`Expected c_rehash symlink pointing to mounted CA PEM, got: ${JSON.stringify(runtimeWithCa.hashSymlinks)}`,
				).toBe(true);

				expect(
					runtimeWithCa.n8nPid,
					'Expected to inspect the running n8n Node process inside the container',
				).not.toBeNull();
				expect(
					runtimeWithCa.sslCertDir,
					`Expected running n8n process to set SSL_CERT_DIR=${CUSTOM_CERTIFICATES_CONTAINER_DIR}`,
				).toBe(CUSTOM_CERTIFICATES_CONTAINER_DIR);
				expect(
					runtimeWithCa.nodeOptions,
					'Expected running n8n process NODE_OPTIONS to include --use-openssl-ca',
				).toContain('--use-openssl-ca');
				expect(
					runtimeWithCa.nodeExtraCaCerts,
					'Expected NODE_EXTRA_CA_CERTS to remain unset so trust comes only from /opt/custom-certificates',
				).toBeNull();
				expect(
					runtimeWithCa.nodeTlsRejectUnauthorized,
					'Expected NODE_TLS_REJECT_UNAUTHORIZED to remain unset',
				).toBeNull();

				expect(
					probeOutput.attempt.status,
					`Expected HTTP Request node webhook to return HTTP 200, got ${probeOutput.attempt.status}: ${probeOutput.attempt.responseText.slice(0, 400)}`,
				).toBe(200);
				expect(
					probeOutput.attempt.responseBody,
					'Expected HTTP Request node to return the private-CA HTTPS endpoint JSON body',
				).toEqual({ status: 'ok', service: 'tls-proxy' });
				expect(
					probeOutput.execution.status,
					'Expected HTTP Request workflow execution to succeed',
				).toBe('success');
				expect(
					extractFirstNodeJson(probeOutput.execution.runData, 'HTTP Request'),
					'Expected HTTP Request node runData to record the private-CA HTTPS response',
				).toEqual({ status: 'ok', service: 'tls-proxy' });

				// Discriminating assertion: boot n8n against the exact same private-CA HTTPS
				// endpoint without mounting /opt/custom-certificates and verify TLS fails.
				await stack.replaceN8N({
					image: TEST_CONTAINER_IMAGES.n8n,
					mountCustomCaCerts: false,
				});

				assertN8nImage(stack);
				const controlMain = requireMainContainer(stack);
				const mountWithoutCa = inspectContainerCustomCaMount(controlMain.getId());
				expect(
					mountWithoutCa.mounted,
					`Expected replacement n8n container not to mount ${CUSTOM_CERTIFICATES_CONTAINER_DIR}`,
				).toBe(false);

				const runtimeWithoutCa = await probeCustomCaRuntime(controlMain);
				expect(
					runtimeWithoutCa.customCertDirExists,
					`Expected ${CUSTOM_CERTIFICATES_CONTAINER_DIR} to be absent in the control container`,
				).toBe(false);
				expect(
					runtimeWithoutCa.n8nPid,
					'Expected to inspect the running n8n Node process in the control container',
				).not.toBeNull();
				expect(
					runtimeWithoutCa.sslCertDir,
					'Expected SSL_CERT_DIR to be unset without /opt/custom-certificates',
				).toBeNull();
				expect(
					runtimeWithoutCa.nodeOptions ?? '',
					'Expected NODE_OPTIONS not to include --use-openssl-ca without /opt/custom-certificates',
				).not.toContain('--use-openssl-ca');
				expect(
					runtimeWithoutCa.nodeExtraCaCerts,
					'Expected NODE_EXTRA_CA_CERTS to remain unset in the control container',
				).toBeNull();
				expect(
					runtimeWithoutCa.nodeTlsRejectUnauthorized,
					'Expected NODE_TLS_REJECT_UNAUTHORIZED to remain unset in the control container',
				).toBeNull();

				const control = await runUntrustedControl(probe.baseUrl, probeOutput.targetUrl);
				expect(
					control.attempt.ok,
					`Expected HTTP Request node to fail TLS verification without ${CUSTOM_CERTIFICATES_CONTAINER_DIR}, got HTTP ${control.attempt.status}: ${control.attempt.responseText.slice(0, 400)}`,
				).toBe(false);
				expect(
					control.execution.status,
					`Expected control execution to finish with status "error", got "${control.execution.status}"`,
				).toBe('error');
				expect(
					control.execution.errorSummary,
					`Expected control execution error to report TLS certificate verification failure, got: ${control.execution.errorSummary}`,
				).toMatch(TLS_CERT_ERROR_PATTERN);
			},
		});
	},
);
