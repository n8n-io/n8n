import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import semver from 'semver';
import { ensureEnvVar, resolveReleaseTagForTrack, writeGithubOutput } from './github-helpers.mjs';

function isV2Version(version) {
	return (
		typeof version === 'string' &&
		semver.valid(version) === version &&
		semver.major(version) === 2 &&
		!semver.prerelease(version)
	);
}

export function determinePatchRelease(previousVersion, version, v2Pointer) {
	if (
		!isV2Version(previousVersion) ||
		!isV2Version(version) ||
		semver.inc(previousVersion, 'patch') !== version
	) {
		throw new Error(`Expected the next stable v2 patch after ${previousVersion}. Got ${version}.`);
	}
	if (v2Pointer && semver.lt(version, v2Pointer)) {
		throw new Error(`Cannot publish ${version} before the v2 pointer at ${v2Pointer}.`);
	}
	return { previous_version: previousVersion, version };
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const base = ensureEnvVar('RELEASE_BASE_SHA');
	const previous = JSON.parse(
		execFileSync('git', ['show', `${base}:package.json`], { encoding: 'utf8' }),
	);
	const current = JSON.parse(readFileSync('./package.json', 'utf8'));
	const v2Pointer = resolveReleaseTagForTrack('v2')?.version;
	writeGithubOutput(determinePatchRelease(previous.version, current.version, v2Pointer));
}
