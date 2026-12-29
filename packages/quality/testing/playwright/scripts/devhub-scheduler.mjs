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

export async function verifyRun(run, attempt = process.env.GITHUB_RUN_ATTEMPT) {
	const send = schedulerClient();
	const result =
		attempt === process.env.GITHUB_RUN_ATTEMPT
			? await send('status', { run })
			: await send('retry', { run, attempt: Number(attempt), runner: 'shard-1' });
	if (result.complete !== true) throw Error('DevHub E2E run is incomplete. Re-run all jobs.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { run, attempt } = JSON.parse(process.env.E2E_SCHEDULER);
	await verifyRun(run, attempt);
}
