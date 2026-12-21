import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { generate, variants } from './docker-tags.mjs';

const env = process.env;
const publish = env.PUSH_ENABLED === 'true';
const args = [
	'buildx',
	'bake',
	'-f',
	'docker/docker-bake.hcl',
	publish ? 'release' : 'distroless',
	'--provenance=false',
	'--sbom=false',
	'--metadata-file',
	join(env.RUNNER_TEMP, 'bake-metadata.json'),
];
if (publish) {
	args.push('--set', '*.output=type=image,oci-mediatypes=true,push=true');
	for (const label of Object.keys(variants)) {
		const { all } = generate(label, {
			version: env.N8N_VERSION,
			platform: env.PLATFORMS,
			sha: env.SHORT_SHA,
			date: env.DATE_TAG,
			'include-docker': env.PUSH_TO_DOCKER === 'true',
		});
		env[`${label.toUpperCase().replaceAll('-', '_')}_TAGS`] = all.join(',');
	}
}
execFileSync('docker', args, { stdio: 'inherit' });
