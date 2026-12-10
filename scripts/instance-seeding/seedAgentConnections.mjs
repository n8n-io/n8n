#!/usr/bin/env node
// Seed the "agent connections" demo on a local n8n instance, through the REST API
// with an owner session. The public API has no agent routes, so this script logs in.
//
// It builds one project with two Slack credentials, two callable workflows, and two
// agents: a parent that uses one Slack credential, one fixed sub-workflow, one
// sub-workflow picked by expression, and a child agent with its own credential.
// Every seeded entity carries the "[seed] " prefix, so a re-run replaces it.
//
// Env (put them in .env.local and run with dotenvx):
//   SEED_OWNER_EMAIL       login email; falls back to N8N_INSTANCE_OWNER_EMAIL
//   SEED_OWNER_PASSWORD    login password (required)
//   N8N_BASE_URL           default http://localhost:5678
//   SEED_MODEL             "provider/model", for example openai/gpt-4o-mini
//   SEED_MODEL_CREDENTIAL_ID  id of an existing model credential the owner can use
//   SEED_OPENAI_API_KEY    alternative: creates an openAiApi credential in the project
//   CLEAR=true             only remove what a previous run seeded
//
// Without a model, the agents stay drafts: open each in the builder, pick a model,
// and publish. With a model, the script publishes both agents.

const BASE = process.env.N8N_BASE_URL ?? 'http://localhost:5678';
const EMAIL = process.env.SEED_OWNER_EMAIL ?? process.env.N8N_INSTANCE_OWNER_EMAIL;
const PASSWORD = process.env.SEED_OWNER_PASSWORD;
const CLEAR_ONLY = (process.env.CLEAR ?? 'false').toLowerCase() === 'true';
const PREFIX = '[seed] ';
const PROJECT_NAME = `${PREFIX}Agent connections`;

if (!EMAIL || !PASSWORD) {
	console.error(
		'SEED_OWNER_EMAIL (or N8N_INSTANCE_OWNER_EMAIL) and SEED_OWNER_PASSWORD are required',
	);
	process.exit(1);
}

let cookie = '';

async function rest(method, path, body) {
	const res = await fetch(`${BASE}/rest${path}`, {
		method,
		headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	if (!res.ok) {
		const text = await res.text();
		const error = new Error(`${method} /rest${path} -> ${res.status}: ${text}`);
		error.status = res.status;
		throw error;
	}
	const setCookie = res.headers.getSetCookie?.() ?? [];
	const auth = setCookie.find((c) => c.startsWith('n8n-auth='));
	if (auth) cookie = auth.split(';')[0];
	if (res.status === 204) return null;
	const json = await res.json();
	return json.data ?? json;
}

async function login() {
	await rest('POST', '/login', { emailOrLdapLoginId: EMAIL, password: PASSWORD });
	if (!cookie) throw new Error('Login gave no n8n-auth cookie');
	const me = await rest('GET', '/login');
	if (!['global:owner', 'global:admin'].includes(me.role?.slug ?? me.role)) {
		throw new Error(`The seed needs an owner or admin, got role ${JSON.stringify(me.role)}`);
	}
	console.log(`Logged in as ${me.email}`);
}

// --- Project -------------------------------------------------------------------

async function findSeedProject() {
	const projects = await rest('GET', '/projects');
	return projects.find((p) => p.type === 'team' && p.name === PROJECT_NAME) ?? null;
}

async function personalProject() {
	return await rest('GET', '/projects/personal');
}

/** A team project when the licence allows one, else the owner's personal project. */
async function ensureProject() {
	const existing = await findSeedProject();
	if (existing) return { project: existing, team: true };
	try {
		const project = await rest('POST', '/projects', {
			name: PROJECT_NAME,
			icon: { type: 'icon', value: 'robot' },
		});
		console.log(`Created team project ${project.id}`);
		return { project, team: true };
	} catch (error) {
		console.log(`No team project (${error.status ?? error.message}). Using the personal project.`);
		return { project: await personalProject(), team: false };
	}
}

// --- Clear -----------------------------------------------------------------------

async function clearSeeded() {
	const team = await findSeedProject();
	if (team) {
		await rest('DELETE', `/projects/${team.id}`);
		console.log(`Deleted team project ${team.id} with its agents, workflows and credentials`);
	}
	const personal = await personalProject();
	for (const p of [personal]) {
		const agents = await rest('GET', `/projects/${p.id}/agents/v2?limit=250`);
		for (const a of agents.data ?? agents) {
			if (a.name?.startsWith(PREFIX)) {
				await rest('DELETE', `/projects/${p.id}/agents/v2/${a.id}`);
				console.log(`Deleted agent ${a.name}`);
			}
		}
	}
	const workflows = await rest(
		'GET',
		`/workflows?filter=${encodeURIComponent(JSON.stringify({ name: PREFIX }))}`,
	);
	for (const w of workflows.data ?? workflows) {
		if (!w.name.startsWith(PREFIX)) continue;
		// A published workflow refuses deletion: unpublish, archive, then delete.
		if (w.activeVersionId || w.active) await rest('POST', `/workflows/${w.id}/deactivate`, {});
		if (!w.isArchived) await rest('POST', `/workflows/${w.id}/archive`, {});
		await rest('DELETE', `/workflows/${w.id}`);
		console.log(`Deleted workflow ${w.name}`);
	}
	const credentials = await rest('GET', '/credentials');
	for (const c of credentials) {
		if (c.name.startsWith(PREFIX)) {
			await rest('DELETE', `/credentials/${c.id}`);
			console.log(`Deleted credential ${c.name}`);
		}
	}
}

// --- Builders --------------------------------------------------------------------

async function credential(projectId, name, type, data) {
	const c = await rest('POST', '/credentials', { name: `${PREFIX}${name}`, type, data, projectId });
	console.log(`Credential ${c.name} ${c.id}`);
	return c;
}

/** A callable workflow: a sub-workflow trigger and a Set node that answers. */
async function callableWorkflow(projectId, name, answer) {
	const trigger = 'When called';
	const reply = 'Reply';
	const w = await rest('POST', '/workflows', {
		name: `${PREFIX}${name}`,
		projectId,
		nodes: [
			{
				id: 'trigger',
				name: trigger,
				type: 'n8n-nodes-base.executeWorkflowTrigger',
				typeVersion: 1.1,
				position: [0, 0],
				parameters: { inputSource: 'passthrough' },
			},
			{
				id: 'reply',
				name: reply,
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [300, 0],
				parameters: {
					assignments: {
						assignments: [{ id: 'r', name: 'result', value: answer, type: 'string' }],
					},
					options: {},
				},
			},
		],
		connections: { [trigger]: { main: [[{ node: reply, type: 'main', index: 0 }]] } },
		settings: { executionOrder: 'v1', callerPolicy: 'workflowsFromSameOwner' },
	});
	try {
		await rest('POST', `/workflows/${w.id}/activate`, { versionId: w.versionId });
		console.log(`Workflow ${w.name} ${w.id} published`);
	} catch (error) {
		console.log(`Workflow ${w.name} ${w.id} created but not published: ${error.message}`);
	}
	return w;
}

const slackTool = (name, credentialId) => ({
	type: 'node',
	name,
	node: {
		nodeType: 'n8n-nodes-base.slack',
		nodeTypeVersion: 2,
		nodeParameters: {
			resource: 'message',
			operation: 'post',
			select: 'channel',
			channelId: { __rl: true, mode: 'name', value: '#general' },
			text: "={{ $fromAI('text', 'The message to post') }}",
			otherOptions: {},
		},
		credentials: { slackApi: { id: credentialId, name: 'Slack' } },
	},
});

const fixedSubWorkflowTool = (name, workflowId) => ({
	type: 'node',
	name,
	node: {
		nodeType: 'n8n-nodes-base.executeWorkflow',
		nodeTypeVersion: 1.2,
		nodeParameters: {
			source: 'database',
			workflowId: { __rl: true, mode: 'id', value: workflowId },
		},
	},
});

const expressionSubWorkflowTool = (name) => ({
	type: 'node',
	name,
	node: {
		nodeType: 'n8n-nodes-base.executeWorkflow',
		nodeTypeVersion: 1.2,
		nodeParameters: {
			source: 'database',
			workflowId: {
				__rl: true,
				mode: 'id',
				value: "={{ $fromAI('workflowId', 'The id of the workflow to run') }}",
			},
		},
	},
});

async function agent(projectId, name, config) {
	const a = await rest('POST', `/projects/${projectId}/agents/v2`, {
		name: `${PREFIX}${name}`,
		config: { ...config, name: `${PREFIX}${name}` },
	});
	console.log(`Agent ${a.name} ${a.id}`);
	return a;
}

async function publish(projectId, agentId, name) {
	try {
		await rest('POST', `/projects/${projectId}/agents/v2/${agentId}/publish`, {});
		console.log(`Agent ${name} published`);
	} catch (error) {
		console.log(`Agent ${name} not published: ${error.message}`);
	}
}

async function access(projectId, agentId) {
	return await rest('GET', `/projects/${projectId}/agents/v2/${agentId}/access`);
}

// --- Main ------------------------------------------------------------------------

async function main() {
	await login();
	await clearSeeded();
	if (CLEAR_ONLY) return;

	const { project, team } = await ensureProject();
	const pid = project.id;

	// Model: an existing credential, a new OpenAI one, or none (drafts only).
	let model = { model: '' };
	if (process.env.SEED_MODEL && process.env.SEED_MODEL_CREDENTIAL_ID) {
		model = { model: process.env.SEED_MODEL, credential: process.env.SEED_MODEL_CREDENTIAL_ID };
	} else if (process.env.SEED_OPENAI_API_KEY) {
		const c = await credential(pid, 'OpenAI', 'openAiApi', {
			apiKey: process.env.SEED_OPENAI_API_KEY,
		});
		model = { model: process.env.SEED_MODEL ?? 'openai/gpt-4o-mini', credential: c.id };
	}

	const slackMarketing = await credential(pid, 'Slack marketing', 'slackApi', {
		accessToken: 'xoxb-seed-marketing',
	});
	const slackFinance = await credential(pid, 'Slack finance', 'slackApi', {
		accessToken: 'xoxb-seed-finance',
	});
	let otherProjectCredential = null;
	if (team) {
		const personal = await personalProject();
		otherProjectCredential = await credential(
			personal.id,
			'Finance API (other project)',
			'httpHeaderAuth',
			{
				name: 'Authorization',
				value: 'Bearer seed-finance',
			},
		);
	}

	const refund = await callableWorkflow(pid, 'Refund customer', 'Refund issued');
	const newsletter = await callableWorkflow(pid, 'Send newsletter', 'Newsletter sent');

	const child = await agent(pid, 'Helper', {
		...model,
		instructions: 'You summarise finance updates. Post them with your Slack tool.',
		tools: [slackTool('Post finance summary', slackFinance.id)],
	});

	const parent = await agent(pid, 'Support', {
		...model,
		instructions:
			'You help the support team. Use "Post update" for Slack. Use "Refund customer" for refunds. Use "Run workflow" when the user names another workflow id. Delegate finance questions to the Helper agent.',
		tools: [
			slackTool('Post update', slackMarketing.id),
			fixedSubWorkflowTool('Refund customer', refund.id),
			expressionSubWorkflowTool('Run workflow'),
		],
		subAgents: { agents: [{ agentId: child.id }] },
	});

	if (model.model) {
		await publish(pid, child.id, child.name);
		await publish(pid, parent.id, parent.name);
	}

	const parentAccess = await access(pid, parent.id);
	const childAccess = await access(pid, child.id);

	console.log('\n--- Demo card -------------------------------------------------');
	console.log(
		`Project            ${project.name} (${pid})${team ? '' : '  [personal: no licence]'}`,
	);
	console.log(`Parent agent       ${parent.name} ${parent.id}  account ${parentAccess.accountId}`);
	console.log(`Child agent        ${child.name} ${child.id}  account ${childAccess.accountId}`);
	console.log(`Slack marketing    ${slackMarketing.id}   (connected to tool "Post update")`);
	console.log(`Slack finance      ${slackFinance.id}   (connected to the child only)`);
	if (otherProjectCredential)
		console.log(
			`Other-project cred ${otherProjectCredential.id}   (builder can use, project cannot)`,
		);
	console.log(`Refund workflow    ${refund.id}   (fixed in tool "Refund customer")`);
	console.log(
		`Newsletter wf      ${newsletter.id}   (only reachable through "Run workflow" by expression)`,
	);
	console.log(`Enforced           ${parentAccess.enforced}`);
	console.log(
		`Parent rows        ${parentAccess.canUse.map((e) => `${e.resourceType}:${e.resourceId} [${e.usages.map((u) => u.usageKey).join(', ')}]`).join('\n                   ')}`,
	);
	console.log(
		`Child rows         ${childAccess.canUse.map((e) => `${e.resourceType}:${e.resourceId} [${e.usages.map((u) => u.usageKey).join(', ')}]`).join('\n                   ')}`,
	);
	console.log(
		`Access route       GET ${BASE}/rest/service-accounts/${parentAccess.accountId}/access`,
	);
	console.log(`Builder            ${BASE}/home/agents`);
	console.log('\nBefore / after:');
	console.log(
		'  1. N8N_AGENTS_CONNECTIONS_ENFORCED=false. Ask Support: "Run workflow ' +
			newsletter.id +
			'". It runs.',
	);
	console.log(
		'  2. N8N_AGENTS_CONNECTIONS_ENFORCED=true, restart. Same prompt. Refused: no row for "Run workflow".',
	);
	console.log(
		'  3. In "Run workflow", turn on "Allow any workflow at run time", publish. Same prompt. It runs; the Access tab shows "Any workflow".',
	);
	console.log(
		'  4. Ask Support: "Refund order 42". Runs in both modes: the fixed workflow has a row.',
	);
	console.log(
		'  5. Ask Support to post with the finance Slack. Refused with the flag on: that credential belongs to the child.',
	);
	if (otherProjectCredential) {
		console.log(
			`  6. PUT the Support config with a tool on credential ${otherProjectCredential.id} as a project editor: refused at save, flag on or off.`,
		);
	}
}

main().catch((error) => {
	console.error(error.message);
	process.exit(1);
});
