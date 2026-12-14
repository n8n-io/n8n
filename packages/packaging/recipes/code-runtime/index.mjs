const recipeDirectory = import.meta.dirname;

const RUNTIME = 'n8n-js';

function archiveName(version, architecture) {
	const volumeVersion = version.toLowerCase().replaceAll('+', '_');
	return `code-runtime-${RUNTIME}-${volumeVersion}-${architecture}`;
}

async function build(run, architecture, target, options) {
	await run('docker', [
		'buildx',
		'build',
		'--platform',
		`linux/${architecture}`,
		'--target',
		target,
		...options,
		recipeDirectory,
	]);
}

export default {
	name: archiveName,

	/** `inputDirectory` is the build output of `@n8n/code-runtime-js`. */
	async stage({ directory, inputDirectory, sourceImage, architecture, run }) {
		if (!inputDirectory || sourceImage) {
			throw new Error('The code runtime recipe needs the build output of @n8n/code-runtime-js');
		}
		await build(run, architecture, 'volume', [
			'--build-context',
			`runtime=${inputDirectory}`,
			'--output',
			`type=local,dest=${directory}`,
		]);
	},

	async smokeTest({ directory, architecture, run }) {
		await build(run, architecture, 'smoke', [
			'--build-context',
			`extracted-volume=${directory}`,
			'--no-cache-filter',
			'smoke',
			'--output',
			'type=cacheonly',
		]);
	},
};
