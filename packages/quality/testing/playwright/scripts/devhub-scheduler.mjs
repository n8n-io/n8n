import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const endpoint = 'https://devhub.services.n8n.cloud/api/v1/ci/scheduler';

const schedulerErrors = new Set([
	'Unknown run',
	'Incompatible scheduler policy',
	'Invalid scheduler plan',
	'Metrics must match selected specs',
	'Runner limit reached',
	'Scheduler unavailable',
	'Invalid manifest',
	'Different manifest',
	'Duplicate test IDs',
	'Expired or stale claim',
	'Unknown claim',
	'Missing or invalid test IDs',
	'Stale runner',
	'Runner capacity reached',
	'Scheduler plan limit reached',
	'Scheduler workflow not authorized',
]);

async function readJson(response) {
	try {
		return await response.json();
	} catch {
		throw Error('Invalid JSON response during scheduler request');
	}
}

export function schedulerClient() {
	let token;
	let refreshAt = 0;
	async function identity() {
		if (token && Date.now() < refreshAt) return token;
		const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
		url.searchParams.set('audience', 'devhub-ci-scheduler');
		const response = await fetch(url, {
			headers: { authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
			redirect: 'error',
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) throw Error('GitHub OIDC: HTTP ' + response.status);
		const { value } = await readJson(response);
		if (!value) throw Error('GitHub did not issue a scheduler token');
		token = value;
		refreshAt = Date.now() + 180_000;
		return token;
	}
	return async function send(action, input) {
		const body = JSON.stringify(input);
		for (let attempt = 0; ; attempt++) {
			let status;
			try {
				const response = await fetch(endpoint + '/' + action, {
					method: 'POST',
					redirect: 'error',
					signal: AbortSignal.timeout(8000),
					headers: {
						authorization: 'Bearer ' + (await identity()),
						'content-type': 'application/json',
					},
					body,
				});
				if (response.ok) return await readJson(response);
				status = response.status;
				const detail = await response.json().catch(() => null);
				const reason = schedulerErrors.has(detail?.error) ? ' (' + detail.error + ')' : '';
				throw Error('DevHub scheduler ' + action + ': HTTP ' + status + reason);
			} catch (error) {
				if (action === 'plan' || attempt >= 2 || (status < 500 && status !== 401 && status !== 429))
					throw error;
				if (status === 401) token = undefined;
				await sleep(200 * 2 ** attempt);
			}
		}
	};
}

export async function planRun(specs, maxRunners, metrics) {
	if (
		!specs.length ||
		!process.env.ACTIONS_ID_TOKEN_REQUEST_URL ||
		!process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
	)
		return;
	let plan;
	try {
		plan = await schedulerClient()('plan', {
			changedFiles: [],
			maxRunners,
			metrics: Object.fromEntries(
				specs.filter(({ path }) => metrics[path]).map(({ path }) => [path, metrics[path]]),
			),
			specs: specs.map(({ path, fixturePools }) => ({ path, fixturePools })),
		});
	} catch (error) {
		console.error('::warning::Cannot plan with DevHub. Using static shards. ' + error.message);
		return;
	}
	if (plan.strategy === 'static') return;
	if (
		plan.strategy !== 'dynamic' ||
		typeof plan.run !== 'string' ||
		!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(plan.run) ||
		!Number.isInteger(plan.shardCount) ||
		plan.shardCount < 1 ||
		plan.shardCount > Math.min(maxRunners, specs.length) ||
		!Array.isArray(plan.specs) ||
		plan.specs.length !== specs.length ||
		specs.some(({ path }, i) => plan.specs[i] !== path)
	) {
		throw Error('DevHub plan does not match the selected E2E specs');
	}
	return plan;
}

function readReceipts() {
	const dir = process.env.E2E_RECEIPTS;
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((file) => file.endsWith('.json'))
		.map((file) => {
			const [attempt, , shard] = file.slice(0, -5).split('-');
			return {
				...JSON.parse(readFileSync(join(dir, file), 'utf8')),
				attempt,
				shard: Number(shard),
			};
		});
}

export function retrySpecs(plan, shard) {
	const original = readReceipts().filter((receipt) => receipt.attempt === plan.attempt);
	const own = original.find((receipt) => receipt.shard === shard);
	if (own) {
		const retry = own.failed.length ? own.failed : own.specs;
		return plan.specs.filter((spec) => retry.includes(spec));
	}
	const finished = new Set(original.flatMap((receipt) => receipt.specs));
	const missing = Array.from({ length: plan.shardCount }, (_, i) => i + 1).filter(
		(id) => !original.some((receipt) => receipt.shard === id),
	);
	return plan.specs
		.filter((spec) => !finished.has(spec))
		.filter((_, i) => missing[i % missing.length] === shard);
}

export async function verifyRun(plan, receipts) {
	if (plan.attempt === process.env.GITHUB_RUN_ATTEMPT) {
		const result = await schedulerClient()('status', { run: plan.run });
		if (result.complete === true) return;
	} else {
		const finished = new Set(
			(receipts ?? readReceipts()).flatMap(({ specs, failed }) =>
				specs.filter((spec) => !failed.includes(spec)),
			),
		);
		if (plan.specs.every((spec) => finished.has(spec))) return;
	}
	throw Error('E2E run is incomplete. Re-run failed jobs.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	await verifyRun(JSON.parse(process.env.E2E_SCHEDULER));
}
