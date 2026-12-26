import { spawnSync } from 'node:child_process';

import { observeHookedMethods } from './catalogue';
import { parseHookLine } from './control';
import { loadManifest } from '../cli/manifest';
import { logs } from '../process';
import { HarnessStack, stopAllStacks } from '../stack';
import { chain, nodes, webhookPath } from '../workflows';

const scenarioImages = [
	...new Set(
		Object.values(loadManifest()).flatMap((scenario) => [scenario.before, scenario.after]),
	),
]
	.filter((image): image is string => image !== null)
	.sort();
const localImages = scenarioImages.filter(
	(image) => spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0,
);
const images = localImages.length
	? localImages
	: [process.env.TEST_IMAGE_N8N ?? 'n8nio/n8n:2.42.2'];

afterEach(async () => await stopAllStacks());

describe.each([...new Set([...images, ...scenarioImages])])('%s', (image) => {
	it.skipIf(!images.includes(image))('has every method the scenarios hook', async () => {
		const hooks = observeHookedMethods(image.split(':')[1]);
		const harness = await HarnessStack.start({
			name: 'hook-matrix',
			workers: 1,
			runners: 'internal',
			scale: 1,
			hooks,
			image,
		});
		await harness.api.signIn();
		const path = webhookPath('matrix');
		const workflowId = await harness.api.createWorkflow(
			chain('hook matrix', [
				nodes.webhook(path),
				nodes.code('Code', 'return [{ json: { ok: true } }];'),
			]),
		);
		expect((await harness.api.webhook(path)).status).toBe(200);
		const [executionId] = await harness.db.executionsOf(workflowId);
		expect((await harness.db.waitForExecution(executionId, 60_000)).status).toBe('success');

		const events = (
			await Promise.all(harness.n8nContainers().map(async ({ container }) => await logs(container)))
		)
			.join('\n')
			.split('\n')
			.map(parseHookLine);
		const notInstalled = hooks
			.filter((hook) => !events.some((e) => e?.point === hook.point && e.event === 'installed'))
			.map((hook) => `${hook.file} ${hook.target}.${hook.method}`);
		expect(notInstalled).toEqual([]);
	});
});
