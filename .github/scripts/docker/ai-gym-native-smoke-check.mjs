#!/usr/bin/env node

// Verify the AI Gym loads its native addon from the platform package that the
// image build supplies, and that a tenant answers a Slack call. Agent test
// chats use the Gym when N8N_AGENTS_SIMULATION_BACKEND is `gym`.

import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const n8nInstallDir = process.env.N8N_INSTALL_DIR || '/usr/local/lib/node_modules/n8n';
const require = createRequire(path.join(n8nInstallDir, 'package.json'));

if (process.env.AIGYM_ADDON_PATH) {
	throw new Error('Unset AIGYM_ADDON_PATH: this check must load the addon of the image');
}

// The package is ESM only.
const { Gym } = await import(pathToFileURL(require.resolve('@n8n/ai-gym')).href);

const gym = await Gym.create({ clock: 'wall' });
try {
	const { vendors } = await gym.manifest();
	if (!vendors.some((vendor) => vendor.slug === 'slack')) {
		throw new Error(`No Slack in the Gym manifest: ${vendors.length} vendors found`);
	}

	const tenant = await gym.createTenant({ id: 'image-smoke-check' });
	const credential = await tenant.mintCredential('slack');
	const request = tenant.requestHandler({
		services: ['slack'],
		authorization: `Bearer ${credential.token}`,
	});
	const response = await request({ method: 'POST', url: 'https://slack.com/api/auth.test' });
	if (response?.statusCode !== 200 || response.body?.ok !== true) {
		throw new Error(`Unexpected auth.test answer: ${JSON.stringify(response)}`);
	}
	await tenant.destroy();
} finally {
	await gym.close();
}

console.log(`AI Gym native addon smoke check passed (${process.platform}-${process.arch}).`);
