#!/usr/bin/env node
/**
 * Records the reference data of `@n8n/ai-gym-ts` from the Zig AI Gym (`@n8n/ai-gym`):
 *
 * - the golden file of each provider: the masked replies to each conformance case, in each mode;
 * - `linear/mcp-tools.json`: the definitions of the Linear MCP tools that the TypeScript Gym
 *   serves, in the order of the Zig Gym.
 *
 * Run it while the Zig Gym is installed. The files are data: the TypeScript Gym and its tests
 * read them with no Zig installed.
 *
 * Build the TypeScript Gym first: `pnpm --filter @n8n/ai-gym-ts build`. Run from `packages/cli`,
 * then format the output:
 * `node scripts/ai-gym-record-golden.mjs`
 * `pnpm exec biome format --write ../@n8n/ai-gym-ts/src/providers`
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const {
	CONFORMANCE_MODES,
	MASKING_RULES,
	runConformance,
} = require('@n8n/ai-gym-ts/dist/conformance/conformance.js');
const { PROVIDER_CONFORMANCE } = require('@n8n/ai-gym-ts/dist/conformance/providers.js');

const zigMain = require.resolve('@n8n/ai-gym');
const zigPackage = JSON.parse(readFileSync(join(dirname(zigMain), '..', 'package.json'), 'utf8'));
const srcDir = join(dirname(require.resolve('@n8n/ai-gym-ts/package.json')), 'src', 'providers');

// The options of n8n, so the Zig Gym runs as in a test chat.
const { Gym } = await import('@n8n/ai-gym');
const gym = await Gym.create({
	clock: 'wall',
	autoDeliverWebhooks: false,
	outboundFetch: async () => {
		throw new Error('The AI Gym does not send requests out of n8n.');
	},
});

for (const [provider, conformance] of Object.entries(PROVIDER_CONFORMANCE)) {
	const modes = {};
	for (const mode of CONFORMANCE_MODES) {
		modes[mode] = await runConformance(gym, conformance, mode, `golden-${provider}-${mode}`);
	}
	const golden = {
		header: {
			producedBy: `${zigPackage.name}@${zigPackage.version}`,
			platform: `${os.platform()}-${os.arch()}`,
			node: process.version,
			recordedAt: new Date().toISOString(),
			masking: MASKING_RULES,
		},
		services: conformance.services,
		modes,
	};
	const file = join(srcDir, provider, 'golden.json');
	writeFileSync(file, `${JSON.stringify(golden, null, '\t')}\n`);
	const calls = modes.plain.length;
	const served = modes.plain.filter((reply) => reply.served).length;
	console.log(`${provider}: ${calls} cases, ${served} served (plain) -> ${file}`);
}

const LINEAR_MCP_TOOLS = new Set([
	'list_teams',
	'get_team',
	'list_issues',
	'get_issue',
	'save_issue',
	'list_comments',
	'list_users',
]);
const tenant = await gym.createTenant({ id: 'record-linear-tools' });
const { token } = await tenant.mintCredential('linear');
const reply = await tenant.requestHandler({ services: ['linear'] })({
	method: 'POST',
	url: 'https://mcp.linear.app/mcp',
	headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
	body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
});
const tools = (reply?.body?.result?.tools ?? []).filter((tool) => LINEAR_MCP_TOOLS.has(tool.name));
const missing = [...LINEAR_MCP_TOOLS].filter((name) => !tools.some((tool) => tool.name === name));
if (missing.length > 0) throw new Error(`The Zig Gym does not list ${missing.join(', ')}.`);
const toolsFile = join(srcDir, 'linear', 'mcp-tools.json');
writeFileSync(toolsFile, `${JSON.stringify(tools, null, '\t')}\n`);
console.log(`linear: ${tools.length} MCP tools -> ${toolsFile}`);

gym.close();
// A closed Zig Gym keeps the process alive.
process.exit(0);
