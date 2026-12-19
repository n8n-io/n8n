/**
 * Run these tests by running
 *
 * node --test ./.github/scripts/send-docker-stats.test.mjs
 * */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('./send-docker-stats.mjs', import.meta.url));

/** Serves the QA metrics webhook and records each payload it receives. */
async function startWebhook() {
	const payloads = [];
	let notify;
	const received = new Promise((resolve) => (notify = resolve));
	const server = createServer((req, res) => {
		let body = '';
		req.setEncoding('utf8');
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			payloads.push(JSON.parse(body));
			res.writeHead(200, { connection: 'close' }).end();
			notify();
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		url: `http://127.0.0.1:${server.address().port}/`,
		// The script sends fire-and-forget and exits before the request lands.
		// Fail with a clear error when it sends nothing at all.
		waitForPayload: () =>
			Promise.race([
				received.then(() => payloads[0]),
				new Promise((_, reject) =>
					setTimeout(() => reject(new Error('no metrics request received')), 5_000).unref(),
				),
			]),
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections?.();
				server.close(resolve);
			}),
	};
}

/** Runs the script with the given manifests in its working directory and returns the sent payload. */
async function runWithManifests(manifests) {
	const dir = mkdtempSync(join(tmpdir(), 'send-docker-stats-'));
	const webhook = await startWebhook();
	try {
		for (const [name, content] of Object.entries(manifests)) {
			const file = join(dir, name);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, JSON.stringify(content));
		}
		await new Promise((resolve, reject) => {
			execFile(
				process.execPath,
				[SCRIPT_PATH],
				{
					cwd: dir,
					env: {
						...process.env,
						CI: 'true',
						QA_METRICS_WEBHOOK_URL: webhook.url,
						QA_METRICS_WEBHOOK_USER: 'test',
						QA_METRICS_WEBHOOK_PASSWORD: 'test',
					},
					timeout: 15_000,
				},
				(error, _stdout, stderr) =>
					error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(),
			);
		});
		return await webhook.waitForPayload();
	} finally {
		rmSync(dir, { recursive: true, force: true });
		await webhook.close();
	}
}

describe('send-docker-stats', () => {
	it('reports buildDuration.total from build-manifest.json in seconds', async () => {
		const payload = await runWithManifests({
			'compiled/build-manifest.json': {
				buildTime: '2026-12-15T00:00:00.000Z',
				artifactSize: '204800K',
				buildDuration: { packageBuild: 400, packageDeploy: 200, total: 615 },
			},
		});

		assert.deepEqual(
			payload.metrics.find((metric) => metric.metric_name === 'build-duration'),
			{
				metric_name: 'build-duration',
				value: 615,
				unit: 's',
				dimensions: { artifact: 'compiled' },
			},
		);
	});

	it('converts buildDurationMs from docker-build-manifest.json to seconds', async () => {
		const payload = await runWithManifests({
			'docker-build-manifest.json': {
				buildTime: '2026-12-15T00:00:00.000Z',
				platform: 'linux/amd64',
				buildDurationMs: 90_500,
				images: [{ imageName: 'n8nio/n8n:local', size: '2048M' }],
			},
		});

		assert.deepEqual(
			payload.metrics.find((metric) => metric.metric_name === 'docker-build-duration'),
			{
				metric_name: 'docker-build-duration',
				value: 90.5,
				unit: 's',
				dimensions: { platform: 'linux/amd64' },
			},
		);
	});
});
