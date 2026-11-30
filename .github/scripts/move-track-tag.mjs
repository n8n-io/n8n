import { ensureEnvVar, ensureReleaseTrack, ensureTagExists, sh, trySh } from './github-helpers.mjs';

function main() {
	const trackEnv = ensureEnvVar('TRACK');
	const track = ensureReleaseTrack(trackEnv);

	const versionInput = ensureEnvVar('VERSION_TAG'); // e.g. n8n@2.7.0

	ensureTagExists(versionInput);

	const ref = `refs/tags/${track}`;
	let pushOption = '-f';
	if (track === 'v2') {
		if (!/^n8n@2\.\d+\.\d+$/.test(versionInput)) {
			throw new Error('The v2 pointer requires a stable v2 release tag.');
		}
		const current = trySh('git', ['rev-parse', '--verify', ref]);
		if (
			current.ok &&
			!trySh('git', ['merge-base', '--is-ancestor', current.out, versionInput]).ok
		) {
			throw new Error(`The ${versionInput} release does not advance the v2 pointer.`);
		}
		pushOption = `--force-with-lease=${ref}:${current.ok ? current.out : ''}`;
	}

	sh('git', ['tag', '-f', track, versionInput]);

	sh('git', ['push', 'origin', pushOption, `${ref}:${ref}`]);

	console.log(`Moved pointer tag ${track} to point to ${versionInput}`);
}

main();
