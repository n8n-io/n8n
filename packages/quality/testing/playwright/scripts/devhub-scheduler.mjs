import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const endpoint = 'https://devhub.services.n8n.cloud/api/v1/ci/scheduler';

// A runner can outlive several GitHub identity tokens. Keep the token in this process only.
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
		const { value } = await response.json();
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
				status = response.status;
				if (response.ok) return await response.json();
				throw Error('DevHub scheduler ' + action + ': HTTP ' + status);
			} catch (error) {
				// Never create a second plan. An exchange retry uses the same completion ID.
				if (action === 'plan' || attempt >= 2 || (status < 500 && status !== 401 && status !== 429))
					throw error;
				if (status === 401) token = undefined;
				await sleep(200 * 2 ** attempt);
			}
		}
	};
}

export async function planRun(specs, maxRunners) {
	if (
		!specs.length ||
		!process.env.ACTIONS_ID_TOKEN_REQUEST_URL ||
		!process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
	)
		return;
	// Janitor, Playwright discovery and quarantine have already selected the exact file list.
	let plan;
	try {
		plan = await schedulerClient()('plan', {
			changedFiles: [],
			maxRunners,
			specs: specs.map(({ path, fixturePools }) => ({ path, fixturePools })),
		});
	} catch (error) {
		console.error('::warning::Cannot plan with DevHub. Using static shards. ' + error.message);
		return;
	}
	if (plan.strategy === 'static') return;
	if (
		plan.strategy !== 'dynamic' ||
		!/^[a-f0-9-]{36}$/.test(plan.run) ||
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

export async function verifyRun(run) {
	const result = await schedulerClient()('status', { run });
	if (result.complete !== true) throw Error('DevHub E2E run is incomplete. Re-run all jobs.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { run } = JSON.parse(process.env.E2E_SCHEDULER);
	await verifyRun(run);
}
