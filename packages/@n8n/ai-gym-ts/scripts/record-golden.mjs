#!/usr/bin/env node
/**
 * Records the golden file of each provider in `PROVIDER_CONFORMANCE` from the reference Gym
 * (`@n8n/ai-gym`): the masked replies to each conformance case, in each mode. The golden files
 * are data: the conformance tests read them with no reference Gym installed.
 *
 * Usage, from this package (see PROVIDERS.md):
 *   pnpm build
 *   node scripts/record-golden.mjs --reference=<folder with @n8n/ai-gym installed> [--provider=<id>]
 *   pnpm exec biome format --write src/providers
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
	options: { reference: { type: 'string' }, provider: { type: 'string' } },
});
if (!values.reference) {
	console.error('Give the folder where @n8n/ai-gym is installed: --reference=<folder>');
	process.exit(1);
}

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(packageDir, 'package.json'));
const { MASKING_RULES, modesOf, runConformance } = require('./dist/conformance/conformance.js');
const { PROVIDER_CONFORMANCE } = require('./dist/conformance/providers.js');

const referenceRequire = createRequire(join(resolve(values.reference), 'package.json'));
let referenceMain;
try {
	referenceMain = referenceRequire.resolve('@n8n/ai-gym');
} catch {
	console.error(`@n8n/ai-gym is not installed in ${resolve(values.reference)}`);
	process.exit(1);
}
const referencePackage = JSON.parse(
	readFileSync(join(dirname(referenceMain), '..', 'package.json'), 'utf8'),
);

const providers = Object.entries(PROVIDER_CONFORMANCE).filter(
	([id]) => !values.provider || id === values.provider,
);
if (providers.length === 0) {
	console.error(`No conformance cases for ${values.provider ?? 'any provider'}.`);
	process.exit(1);
}

// The options of n8n, so the reference Gym runs as in a test chat.
const { Gym } = await import(pathToFileURL(referenceMain).href);
const gym = await Gym.create({
	clock: 'wall',
	autoDeliverWebhooks: false,
	outboundFetch: async () => {
		throw new Error('The AI Gym does not send requests out of n8n.');
	},
});

for (const [provider, conformance] of providers) {
	const modes = {};
	for (const mode of modesOf(conformance)) {
		modes[mode] = await runConformance(gym, conformance, mode, `golden-${provider}-${mode}`);
	}
	const [firstMode] = modesOf(conformance);
	const golden = {
		header: {
			producedBy: `${referencePackage.name}@${referencePackage.version}`,
			platform: `${os.platform()}-${os.arch()}`,
			node: process.version,
			recordedAt: new Date().toISOString(),
			masking: MASKING_RULES,
		},
		services: conformance.services,
		modes,
	};
	const file = join(packageDir, 'src', 'providers', provider, '__tests__', 'golden.json');
	// A new provider has no `__tests__` folder yet.
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(golden, null, '\t')}\n`);
	const replies = modes[firstMode];
	const served = replies.filter((reply) => reply.served).length;
	console.log(`${provider}: ${replies.length} cases, ${served} served (${firstMode}) -> ${file}`);
}

gym.close();
// A closed reference Gym keeps the process alive.
process.exit(0);
