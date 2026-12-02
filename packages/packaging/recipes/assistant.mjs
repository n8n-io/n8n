import { cp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sha256 } from '../pack-volume.mjs';

const image =
	'node:24.22.2-bookworm-slim@sha256:c0a93797ee78814ae6d32fcca2561fdbbe423149c3f5389aad32d86e9fd85bd4';
const platform = 'linux/amd64';

export default {
	name: (version) => `n8n-assistant-${version}`,
	async stage({ directory, inputDirectory, run }) {
		if (!inputDirectory) throw new Error('The Assistant recipe needs staged release inputs');
		await cp(inputDirectory, directory, { recursive: true });
		await run('docker', [
			'run',
			'--rm',
			'--platform',
			platform,
			'--user',
			`${process.getuid()}:${process.getgid()}`,
			'--env',
			'HOME=/tmp',
			'--mount',
			`type=bind,source=${directory},target=/bundle`,
			'--workdir',
			'/bundle',
			image,
			'npm',
			'install',
			'--ignore-scripts',
			'--no-audit',
			'--no-fund',
			'--package-lock=false',
		]);
		await rm(join(directory, 'node_modules', '.package-lock.json'), { force: true });
	},
	async smokeTest({ directory, run }) {
		const readJson = async (name) => JSON.parse(await readFile(join(directory, name), 'utf8'));
		const manifest = await readJson('.assistant-bundle-manifest.json');
		const knowledgeBase = await readJson('knowledge-base/.manifest.json');
		if (
			manifest.schemaVersion !== 1 ||
			manifest.packageJsonSha256 !== (await sha256(join(directory, 'package.json'))) ||
			!knowledgeBase.contentHash ||
			manifest.knowledgeBaseHash !== knowledgeBase.contentHash
		) {
			throw new Error('Assistant bundle manifest does not match the staged workspace');
		}
		const fixture = fileURLToPath(
			new URL('./assistant-smoke-workflow.ts.fixture', import.meta.url),
		);
		await run('docker', [
			'run',
			'--rm',
			'--platform',
			platform,
			'--network=none',
			'--mount',
			`type=bind,source=${directory},target=/bundle,readonly`,
			'--mount',
			`type=bind,source=${fixture},target=/sample.ts,readonly`,
			image,
			'sh',
			'-eu',
			'-c',
			`
				mkdir /tmp/workspace
				cd /tmp/workspace
				cp /bundle/package.json /bundle/tsconfig.json /bundle/build.mjs /bundle/workflow-diagnostics.mts .
				cp /sample.ts workflow.ts
				ln -s /bundle/node_modules node_modules
				node_modules/.bin/tsc --version
				if ! node --import tsx build.mjs ./workflow.ts > result.json; then
					cat result.json >&2
					exit 1
				fi
				node -e 'const result = require("./result.json"); if (!result.success || result.workflow.nodes[0]?.type !== "n8n-nodes-base.manualTrigger") throw Error(JSON.stringify(result))'
			`,
		]);
	},
};
