import { readFileSync } from 'node:fs';
import {
	RELEASE_TRACKS,
	RELEASE_PREFIX,
	listRemoteTagsWithCommits,
	resolveReleaseTagForTrack,
	tagVersionInfoToReleaseCandidateBranchName,
	writeGithubOutput,
} from './github-helpers.mjs';
import semver from 'semver';

/**
 * @param {any} packageVersion
 * @param {{ prerelease?: boolean, v2Maintenance?: boolean }} [options]
 */
export function determineTrack(packageVersion, { prerelease = false, v2Maintenance = false } = {}) {
	if (!semver.valid(packageVersion)) {
		throw new Error(`Package semver not valid. Got ${packageVersion}`);
	}

	let bump = determineBump(packageVersion);
	const releaseType = determineReleaseType(packageVersion);

	if (prerelease) {
		if (semver.major(packageVersion) !== 3 || semver.prerelease(packageVersion) !== null) {
			throw new Error(`Standalone prereleases require a bare v3 version. Got ${packageVersion}`);
		}

		const previousVersion = determinePreviousRelease(packageVersion);
		const output = {
			previous_version: previousVersion,
			version: packageVersion,
			track: 'rc',
			bump,
			new_stable_version: null,
			release_type: 'rc',
			rc_branch: tagVersionInfoToReleaseCandidateBranchName({
				version: packageVersion,
				tag: /** @type {import('./github-helpers.mjs').ReleaseVersion} */ (`n8n@${packageVersion}`),
			}),
			prerelease: true,
		};

		writeGithubOutput(output);
		console.log(
			`Determined prerelease info: ${Object.entries(output)
				.map(([key, val]) => `${key}=${val}`)
				.join(', ')}`,
		);

		return output;
	}

	if (v2Maintenance) {
		if (semver.major(packageVersion) !== 2) {
			throw new Error(`The v2 maintenance track requires a v2 version. Got ${packageVersion}`);
		}

		const previousVersion = resolveReleaseTagForTrack('v2')?.version;
		if (previousVersion && semver.lt(packageVersion, previousVersion)) {
			throw new Error(
				`Cannot publish ${packageVersion} before the v2 pointer at ${previousVersion}`,
			);
		}

		const output = {
			previous_version:
				previousVersion && previousVersion !== packageVersion
					? previousVersion
					: determinePreviousRelease(packageVersion, 2),
			version: packageVersion,
			track: 'v2',
			bump,
			new_stable_version: null,
			release_type: semver.prerelease(packageVersion) ? 'rc' : 'stable',
			rc_branch: '2.x',
			prerelease: false,
		};
		writeGithubOutput(output);
		return output;
	}

	/** @type { Partial<Record<import('./github-helpers.mjs').ReleaseTrack, import('./github-helpers.mjs').TagVersionInfo>> } */
	const trackToReleaseMap = {};
	for (const t of RELEASE_TRACKS) {
		trackToReleaseMap[t] = resolveReleaseTagForTrack(t);
	}

	console.log('Current Tracks: ', JSON.stringify(trackToReleaseMap, null, 4));

	let track = null;
	let newStable = null;

	// Check through our current release versions, if semver matches,
	// we inherit the track pointer from them
	for (const [releaseTrack, tagVersionInfo] of Object.entries(trackToReleaseMap)) {
		if (tagVersionInfo && matchesTrack(tagVersionInfo, packageVersion)) {
			track = releaseTrack;
			break;
		}
	}

	if (!track) {
		if (!trackToReleaseMap.beta?.version) {
			throw new Error(
				'Likely updating to new beta release, but no existing beta tag was found in git.',
			);
		}
		// If not track was found in current versions, we verify we're building a
		// new beta version and the input is not invalid.
		assertNewBetaRelease(trackToReleaseMap.beta.version, packageVersion);

		track = 'beta';
		newStable = trackToReleaseMap.beta.version;
	}

	if (!track) {
		throw new Error('Could not determine track for release. Exiting...');
	}

	const rc_branch = tagVersionInfoToReleaseCandidateBranchName({
		version: packageVersion,
		tag: /** @type {import('./github-helpers.mjs').ReleaseVersion} */ (`n8n@${packageVersion}`),
	});

	const previousVersion = trackToReleaseMap[track]?.version;

	const output = {
		previous_version: previousVersion,
		version: packageVersion,
		track,
		bump,
		new_stable_version: newStable,
		release_type: releaseType,
		rc_branch,
		prerelease: false,
	};

	writeGithubOutput(output);
	console.log(
		`Determined track info: ${Object.entries(output)
			.map(([key, val]) => `${key}=${val}`)
			.join(', ')}`,
	);

	return output;
}

function determinePreviousRelease(packageVersion, major = null) {
	const versions = [...listRemoteTagsWithCommits().keys()]
		.filter((tag) => tag.startsWith(RELEASE_PREFIX))
		.map((tag) => tag.slice(RELEASE_PREFIX.length))
		.filter((version) => semver.valid(version) && semver.lt(version, packageVersion))
		.filter(
			(version) =>
				major === null || (semver.major(version) === major && !semver.prerelease(version)),
		)
		.sort(semver.rcompare);

	if (!versions[0]) {
		throw new Error(`Could not find a release before ${packageVersion}`);
	}

	return versions[0];
}

/**
 * The current version matches the track, if their Major and Minor semvers match.
 *
 * This means that we are working with a patch release
 *
 * @param {import("./github-helpers.mjs").TagVersionInfo} tagVersionInfo
 * @param {any} currentVersion
 */
function matchesTrack(tagVersionInfo, currentVersion) {
	if (semver.major(tagVersionInfo.version) !== semver.major(currentVersion)) {
		return false;
	}
	if (semver.minor(tagVersionInfo.version) !== semver.minor(currentVersion)) {
		return false;
	}
	return true;
}

/**
 * @param {string} currentBetaVersion
 * @param {any} currentVersion
 */
function assertNewBetaRelease(currentBetaVersion, currentVersion) {
	if (semver.major(currentBetaVersion) !== semver.major(currentVersion)) {
		throw new Error('Major version bumps are not allowed by this pipeline');
	}

	const bumpedCurrentBeta = semver.inc(currentBetaVersion, 'minor');
	if (semver.minor(bumpedCurrentBeta) !== semver.minor(currentVersion)) {
		throw new Error(
			`Trying to upgrade minor version by more than one increment. Previous: ${bumpedCurrentBeta}, Requested: ${currentVersion}`,
		);
	}
}

function determineReleaseType(currentVersion) {
	if (currentVersion.includes('-rc.')) {
		return 'rc';
	}
	if (currentVersion.includes('-exp')) {
		return 'rc';
	}
	return 'stable';
}

function determineBump(currentVersion) {
	if (semver.patch(currentVersion) === 0 && determineReleaseType(currentVersion) != 'rc') {
		return 'minor';
	}
	return 'patch';
}

// only run when executed directly, not when imported by tests
if (import.meta.url === `file://${process.argv[1]}`) {
	const packageJson = JSON.parse(readFileSync('./package.json', 'utf8'));
	determineTrack(packageJson.version, {
		prerelease: process.env.PRERELEASE === 'true',
		v2Maintenance: true,
	});
}
