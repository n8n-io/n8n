#!/usr/bin/env node
/**
 * Upgrades the inherited OS packages of n8nio/base and of the Alpine
 * n8nio/runners image that have a fix, before a new digest of the OS image
 * comes, and without a full upgrade of the OS.
 *
 * The scan decides. A package is in scope when the pinned OS image has a
 * fixable finding for it, the pinned base still has the package, and the OS
 * repository has a version that is equal to or newer than the fixed version
 * of Trivy. The package gate also applies: the version must be older than
 * UPSTREAM_GATE_HOURS. On Alpine, the build time (`t:`) of the version in the
 * APKINDEX tells its age. The repository keeps only the newest version of a
 * package, so a version passes only when it is the same and older than the
 * gate on each platform.
 *
 * The result is ALPINE_UPGRADES in docker/docker-bake.hcl: a list of
 * `pkg>=version`. With `>=`, a build never installs a version below the fix,
 * and it does not fail when the repository publishes a newer `-rN`.
 *
 * On Debian, every apt command of the base build reads snapshot.debian.org at
 * DEBIAN_SNAPSHOT, so the same commit always gives the same packages. The
 * snapshot at `now - UPSTREAM_GATE_HOURS` gives the packages that are older
 * than the gate. When a finding of the pinned base has a fix there, the
 * snapshot moves to that time. This also moves the packages that the base
 * installs. The inherited packages in scope go to DEBIAN_UPGRADES as
 * `pkg=version`: the snapshot keeps each version. The snapshot never moves
 * back, and it is never older than the build time of DEBIAN_IMAGE.
 *
 * A change of a list or of the snapshot opens the upgrades PR. The merge
 * changes an input of the base, so master builds the base again, and the
 * chain PR pins it. When a new digest of the OS image has the fix, the
 * package leaves the list.
 *
 * The Alpine runners image builds on PYTHON_IMAGE and has no pinned base. Each
 * package of PYTHON_IMAGE with a finding is in scope, less the packages that
 * the image removes. The result is PYTHON_ALPINE_UPGRADES, with the rules of
 * ALPINE_UPGRADES. The next build of the image takes the list, so no pin PR is
 * necessary. This list has its own PR, because only this list can go to a
 * release branch: master alone builds the bases.
 *
 * Usage: node base-image-upgrades.mjs --group base|runners --candidates <json>
 *   --body <file> [--plan <json>]
 * --plan writes, for each OS image, the findings that the upgrades PR fixes,
 * the findings in the package gate, and the packages in the list, for the
 * report (see base-image-report.mjs). Needs docker and trivy. Reads the hours of the package gate from
 * UPSTREAM_GATE_HOURS. Writes changed=true|false, auto-merge=true|false and
 * auto-merge-reason=<reasons> to $GITHUB_OUTPUT, and the plan to
 * $GITHUB_STEP_SUMMARY. An upgrade that adds a package to the image makes the
 * PR not ready for auto-merge.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import {
	DEFAULT_UPSTREAM_GATE_HOURS,
	PLATFORMS,
	SEVERITIES,
	gateHoursFromEnv,
	gateMs,
	imageCreated,
	readPin,
	readVariable,
	scan,
	setVariable,
	snapshotTime,
	toSnapshot,
} from './base-image-candidates.mjs';
import { BASE_PINS, baseDistro, baseLag, commitOf, bakeFileAt } from './base-image-chain-pr.mjs';
import { autoMergeOutput, renderAutoMerge } from './base-image-pin-pr.mjs';

const BAKE_FILE = 'docker/docker-bake.hcl';

/**
 * The images whose inherited packages get upgrades, with the bake variable of
 * their list and the operator of its entries. Each group has its own PR. A
 * target without a `pin` has no pinned base: `removes` lists the packages of
 * the OS image that its Dockerfile deletes (`apk del apk-tools`).
 */
export const UPGRADE_TARGETS = [
	{
		group: 'base',
		pin: 'RUNTIME_IMAGE',
		source: 'ALPINE_IMAGE',
		variable: 'ALPINE_UPGRADES',
		op: '>=',
	},
	{
		group: 'base',
		pin: 'DEBIAN_RUNTIME_IMAGE',
		source: 'DEBIAN_IMAGE',
		variable: 'DEBIAN_UPGRADES',
		snapshot: 'DEBIAN_SNAPSHOT',
		op: '=',
	},
	{
		group: 'runners',
		source: 'PYTHON_IMAGE',
		variable: 'PYTHON_ALPINE_UPGRADES',
		op: '>=',
		removes: ['apk-tools', 'libapk', 'ca-certificates-bundle'],
	},
];

/** The image of each group, and the introduction of its PR. */
const GROUPS = {
	base: {
		image: 'n8nio/base',
		intro:
			'This PR upgrades inherited OS packages of `n8nio/base` that have a fix in the OS repository, before a new digest of the OS image has the fix. It changes the build args below in `docker/docker-bake.hcl`. After the merge, master builds the base again, and the chain PR pins it.',
	},
	runners: {
		image: 'n8nio/runners (Alpine)',
		intro:
			'This PR upgrades inherited OS packages of the Alpine `n8nio/runners` image that have a fix in the OS repository, before a new digest of `PYTHON_IMAGE` has the fix. It changes the build arg below in `docker/docker-bake.hcl`. The next build of the image takes the list. No pin PR is necessary.\n\nA release branch gets the fix only with a backport of this PR. Keep a package in the list of a release branch until the `PYTHON_IMAGE` of that branch has the fix.',
	},
};

/** The targets of a group. */
export function targetsOf(group) {
	if (!Object.hasOwn(GROUPS, group))
		throw new Error(`${group} is not a group of upgrades: ${Object.keys(GROUPS).join(', ')}`);
	return UPGRADE_TARGETS.filter((target) => target.group === group);
}

/**
 * A shell script that runs in the pinned OS image. It reads "<package>
 * <fixed version>" lines, and prints "<package> <fixed version> <version>
 * <build time>" when the repository has a version that is equal to or newer
 * than the fixed version. apk compares the versions, as the base build does.
 */
const ALPINE_CANDIDATES = `apk update -q >/dev/null || exit 3
for f in /var/cache/apk/APKINDEX.*.tar.gz; do tar -xzOf "$f" APKINDEX; echo; done > /tmp/index
while read -r pkg fixed; do
  found=$(awk -v p="$pkg" '/^P:/ { n = substr($0, 3) } /^V:/ { v = substr($0, 3) } /^t:/ { t = substr($0, 3) } /^$/ { if (n == p) { print v, t; exit } n = ""; v = ""; t = "" }' /tmp/index)
  [ -n "$found" ] || continue
  set -- $found
  [ "$(apk version -t "$1" "$fixed")" = "<" ] || echo "$pkg $fixed $1 $2"
done`;

/**
 * A shell script that prints the packages that an upgrade of its arguments
 * would add. The variable keeps the exit code of apk: in a pipe, a failed
 * simulation would give no package and exit 0.
 */
export const ALPINE_NEW_PACKAGES = `apk update -q >/dev/null || exit 3
out=$(apk add --simulate --no-cache --upgrade "$@") || exit 4
printf '%s\\n' "$out" | sed -n 's/^([0-9]*\\/[0-9]*) Installing \\([^ ]*\\).*/\\1/p'`;

/**
 * The first lines of the Debian scripts. They point apt at snapshot.debian.org
 * at the snapshot in $1, as the debian-root stage of n8n-base does. The image
 * has no CA certificates, so the URIs use HTTP. apt checks the signature of
 * each Release file. The Release files of a snapshot can be past Valid-Until,
 * and a failed download must stop the script, not fall back to old lists.
 */
const DEBIAN_SNAPSHOT_SOURCES = `snapshot=$1
shift
sed -i -E "s#^URIs: http://deb.debian.org/(debian|debian-security)\\$#URIs: http://snapshot.debian.org/archive/\\1/$snapshot#" /etc/apt/sources.list.d/debian.sources
[ "$(grep -c '^URIs: http://snapshot.debian.org/archive/' /etc/apt/sources.list.d/debian.sources)" = 2 ] || exit 4
apt-get -qq -o Acquire::Check-Valid-Until=false -o APT::Update::Error-Mode=any update >/dev/null || exit 3`;

/** As ALPINE_CANDIDATES, for the snapshot in $1. Debian has no build time: the snapshot is the gate. */
const DEBIAN_CANDIDATES = `${DEBIAN_SNAPSHOT_SOURCES}
while read -r pkg fixed; do
  version=$(apt-cache policy "$pkg" | awk '/Candidate:/ { print $2 }')
  [ -n "$version" ] && [ "$version" != "(none)" ] || continue
  if dpkg --compare-versions "$version" ge "$fixed"; then echo "$pkg $fixed $version"; fi
done`;

/** As ALPINE_NEW_PACKAGES, for the snapshot in $1. */
export const DEBIAN_NEW_PACKAGES = `${DEBIAN_SNAPSHOT_SOURCES}
out=$(apt-get install -s --no-install-recommends --only-upgrade "$@") || exit 5
printf '%s\\n' "$out" | sed -n 's/^Inst \\([^ ]*\\) (.*/\\1/p'`;

const keyOf = (finding) => `${finding.id} ${finding.pkg}`;

/**
 * The upgrades of a bake variable, as a map of package to version. `op` is the
 * operator of the entries: `>=` on Alpine (`pkg>=version`), `=` on Debian.
 */
export function parseUpgrades(value, op = '>=') {
	const upgrades = new Map();
	for (const entry of value.split(/\s+/).filter(Boolean)) {
		const at = entry.indexOf(op);
		const [pkg, version] = at > 0 ? [entry.slice(0, at), entry.slice(at + op.length)] : [];
		if (!pkg || !version || /[>=]/.test(pkg))
			throw new Error(`${entry} is not <package>${op}<version>`);
		upgrades.set(pkg, version);
	}
	return upgrades;
}

/** The value of an upgrades bake variable, sorted by package so the same list gives the same text. */
export const renderUpgrades = (upgrades, op = '>=') =>
	[...upgrades]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([pkg, version]) => `${pkg}${op}${version}`)
		.join(' ');

/**
 * The findings of the pinned OS image on one platform of a candidates result:
 * the newest digest less what it adds, plus what it removes.
 */
export function pinnedFindings(platform) {
	const added = new Set(platform.added.map(keyOf));
	return [
		...platform.remaining.filter((finding) => !added.has(keyOf(finding))),
		...platform.removed,
	];
}

/**
 * The findings in scope, once for each CVE and package, with their platforms:
 * the pinned OS image has the finding, and the pinned base still has the
 * package. `basePackages` maps each platform to the package names of the base.
 * Without a pinned base it is null, and each package of the OS image is in
 * scope, less the packages in `removes`.
 */
export function scopeFindings(source, basePackages, removes = []) {
	const findings = new Map();
	for (const platform of source.platforms) {
		const packages = basePackages?.get(platform.platform);
		if (basePackages && !packages) continue;
		for (const finding of pinnedFindings(platform)) {
			if (packages ? !packages.has(finding.pkg) : removes.includes(finding.pkg)) continue;
			const entry = findings.get(keyOf(finding)) ?? { ...finding, platforms: [] };
			entry.platforms.push(platform.platform);
			findings.set(keyOf(finding), entry);
		}
	}
	return [...findings.values()];
}

/** Reads the output of ALPINE_CANDIDATES: a map of package to { version, builtAt, fixed } entries. */
export function parseCandidates(output) {
	const candidates = new Map();
	for (const line of output.split('\n').filter(Boolean)) {
		const [pkg, fixed, version, builtAt] = line.split(' ');
		const entry = candidates.get(pkg) ?? { version, builtAt: Number(builtAt) * 1000, fixed: [] };
		entry.fixed.push(fixed);
		candidates.set(pkg, entry);
	}
	return candidates;
}

/** The first fixed version of a finding: Trivy can list more than one. */
export const fixedOf = (finding) => finding.fixed.split(/,\s*/)[0];

/**
 * The next upgrades list. `current` is the list in the bake file, `findings`
 * the findings in scope (see scopeFindings), and `available` maps each
 * platform to the candidates of its repository (see parseCandidates). A
 * package gets the version of its repository when that version fixes each
 * finding of the package, is the same on each platform, and is older than the
 * gate on each platform. While a newer version is not ready, the package keeps
 * its current entry. A package without a finding in the OS image leaves the
 * list. Returns the list, and the packages that wait, with the reason.
 */
export function planUpgrades({ current, findings, available, now, gateHours }) {
	const upgrades = new Map();
	const waiting = [];
	const byPackage = Map.groupBy(findings, (finding) => finding.pkg);
	for (const [pkg, pkgFindings] of byPackage) {
		const fixes = [...new Set(pkgFindings.map(fixedOf))];
		const found = PLATFORMS.map((platform) => available.get(platform)?.get(pkg));
		let reason = null;
		let gate = false;
		if (found.some((entry) => !entry || !fixes.every((fixed) => entry.fixed.includes(fixed)))) {
			reason = 'the repository has no version with the fix';
		} else if (new Set(found.map((entry) => entry.version)).size > 1) {
			reason = `the platforms have different versions (${found.map((entry) => entry.version).join(', ')})`;
		} else if (found.some((entry) => now - entry.builtAt < gateMs(gateHours))) {
			reason = `\`${found[0].version}\` is in the ${gateHours}-hour package gate`;
			gate = true;
		}
		if (!reason) {
			upgrades.set(pkg, found[0].version);
			continue;
		}
		if (current.has(pkg)) upgrades.set(pkg, current.get(pkg));
		waiting.push({ pkg, reason, gate });
	}
	return { upgrades, waiting };
}

/** Whether the candidates of each platform of a finding have a version with its fix. */
export const fixedIn = (finding, available) =>
	finding.platforms.every((platform) =>
		available.get(platform)?.get(finding.pkg)?.fixed.includes(fixedOf(finding)),
	);

/**
 * The state of the upgrades of one OS image for the report: the findings that
 * the upgrades PR fixes, the findings in the package gate, and the packages in
 * the list on master. A finding is a "<CVE> <package>" key. With `exact`
 * (Debian), `fixes` are all the findings that the PR fixes: a snapshot version
 * can fix only some findings of its package. Without it (Alpine), each
 * finding of an upgraded package is fixed, because the plan needs all of them.
 */
export function upgradeState({
	source,
	current,
	next,
	changed,
	findings,
	fixes = [],
	gate = [],
	exact = false,
}) {
	const { added, changed: moved } = diffUpgrades(current, next);
	const upgraded = new Set([...added, ...moved].map(([pkg]) => pkg));
	const listFixes = exact ? [] : findings.filter((finding) => upgraded.has(finding.pkg));
	const pr = changed ? [...fixes, ...listFixes].map(keyOf) : [];
	return {
		source,
		pr: [...new Set(pr)].sort(),
		gate: [...new Set(gate.map(keyOf))].filter((key) => !pr.includes(key)).sort(),
		listed: [...current.keys()].sort(),
	};
}

/** The findings of a base, once for each CVE and package, with their platforms. `scans` maps platforms to scans. */
export function baseFindingsOf(scans) {
	const findings = new Map();
	for (const [platform, result] of scans) {
		for (const finding of result.findings) {
			const entry = findings.get(keyOf(finding)) ?? { ...finding, platforms: [] };
			entry.platforms.push(platform);
			findings.set(keyOf(finding), entry);
		}
	}
	return [...findings.values()];
}

/**
 * The next Debian snapshot and upgrades list. `baseFindings` are the findings
 * of the pinned base, `findings` the inherited findings in scope (see
 * scopeFindings), and `available` maps each platform to the candidates of the
 * snapshot `candidate` (see parseCandidates). The snapshot moves to
 * `candidate` when it fixes a finding of the base, or when the current
 * snapshot is older than `imageCreated`, the build time of DEBIAN_IMAGE. Then
 * each inherited package in scope gets its version of the new snapshot. When
 * the snapshot does not move, the list keeps its entries for the packages
 * that the OS image still has a finding for.
 */
export function planDebian({
	currentSnapshot,
	current,
	baseFindings,
	findings,
	available,
	candidate,
	imageCreated: created,
}) {
	// The list pins one version, so it must be the same on each platform.
	const versionOf = (pkg) => {
		const found = PLATFORMS.map((platform) => available.get(platform)?.get(pkg));
		const versions = new Set(found.map((entry) => entry?.version));
		return found.every(Boolean) && versions.size === 1 ? found[0].version : null;
	};
	const inScope = new Set(findings.map((finding) => finding.pkg));
	// An inherited package without a version to pin keeps its finding after the move.
	const fixes = baseFindings.filter(
		(finding) =>
			fixedIn(finding, available) && (!inScope.has(finding.pkg) || versionOf(finding.pkg)),
	);
	// A missing or broken snapshot counts as the oldest one, so the next plan sets it.
	const currentTime = snapshotTime(currentSnapshot);
	const since = Number.isNaN(currentTime) ? Number.NEGATIVE_INFINITY : currentTime;
	const tooOld = since < created;
	// A move must not drop a listed package: its fix would go out of the base.
	const keepsList = [...current.keys()].every((pkg) => !inScope.has(pkg) || versionOf(pkg));
	const move = (fixes.length > 0 || tooOld) && keepsList && snapshotTime(candidate) > since;
	const upgrades = new Map();
	const waiting = [];
	for (const pkg of inScope) {
		if (!move) {
			if (current.has(pkg)) upgrades.set(pkg, current.get(pkg));
			continue;
		}
		const version = versionOf(pkg);
		if (version) upgrades.set(pkg, version);
		else waiting.push({ pkg, reason: `the snapshot ${candidate} has no version with the fix` });
	}
	return { snapshot: move ? candidate : currentSnapshot, upgrades, fixes, waiting };
}

/** The changes from the `current` list to the `next` list. */
export function diffUpgrades(current, next) {
	return {
		added: [...next].filter(([pkg]) => !current.has(pkg)),
		changed: [...next].filter(([pkg, version]) => current.has(pkg) && current.get(pkg) !== version),
		removed: [...current].filter(([pkg]) => !next.has(pkg)),
	};
}

/** The section of one list in the upgrades PR body. `op` is the operator of the entries. */
export function renderSection({
	variable,
	current,
	next,
	findings,
	gateHours,
	op = '>=',
	snapshot,
}) {
	const { added, changed, removed } = diffUpgrades(current, next);
	const lines = [
		`### \`${variable}\``,
		'',
		snapshot
			? `\`${snapshot.variable}\`: \`${snapshot.from || '(none)'}\` → \`${snapshot.to}\`. Every apt command of the Debian base reads this snapshot, which is older than the ${gateHours}-hour package gate. It also moves the packages that the base installs. It fixes: ${snapshot.fixes.map((finding) => `${finding.id} (${finding.pkg})`).join(', ') || 'no finding of the base; the snapshot was older than the build time of DEBIAN_IMAGE'}.`
			: `Each version passed the ${gateHours}-hour package gate on each platform.`,
		'',
	];
	if (added.length + changed.length > 0) {
		lines.push(
			'| Package | Upgrade | Findings that it removes |',
			'| --- | --- | --- |',
			...[...added, ...changed].map(([pkg, version]) => {
				const ids = findings
					.filter((finding) => finding.pkg === pkg)
					.sort(
						(a, b) =>
							SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
							a.id.localeCompare(b.id),
					)
					.map((finding) => `${finding.id} (${finding.severity})`);
				const from = current.has(pkg) ? `\`${op}${current.get(pkg)}\` → ` : '';
				return `| \`${pkg}\` | ${from}\`${op}${version}\` | ${ids.join(', ')} |`;
			}),
			'',
		);
	}
	if (removed.length > 0) {
		lines.push(
			`The OS image has the fix now, so these packages leave the list: ${removed.map(([pkg]) => `\`${pkg}\``).join(', ')}.`,
			'',
		);
	}
	return lines;
}

/** The Markdown body of the upgrades PR of a group: one section for each list that changes. */
export function renderBody(sections, { group = 'base', newPackages = [], runUrl }) {
	const reasons =
		newPackages.length > 0
			? [`an upgrade adds packages to the image (${newPackages.join(', ')})`]
			: [];
	return `${[
		GROUPS[group].intro,
		'',
		renderAutoMerge({ ready: reasons.length === 0, reasons }),
		'',
		...sections.flat(),
		`_Opened by \`sec-base-image-refresh.yml\` ([run](${runUrl}))._`,
	].join('\n')}\n`;
}

/** Runs a shell script in an image on one platform. */
function runIn(ref, platform, script, { input, args = [] } = {}) {
	return execFileSync(
		'docker',
		[
			'run',
			'--rm',
			'-i',
			'--platform',
			platform,
			'--user',
			'root',
			'--entrypoint',
			'sh',
			ref,
			'-c',
			script,
			'sh',
			...args,
		],
		{ input: input ?? '', encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] },
	);
}

/** Whether a candidates result has the scans of each platform. */
const hasScans = (source) =>
	PLATFORMS.every((platform) => source.platforms.some((entry) => entry.platform === platform));

/** Scans the pinned base of a target on each platform. */
async function scanBase(hcl, target, workDir) {
	const pin = readPin(hcl, target.pin);
	const builtFrom = commitOf(pin.ref);
	const distro = builtFrom ? baseDistro(await bakeFileAt(builtFrom), target.source) : null;
	return new Map(
		PLATFORMS.map((platform) => [
			platform,
			scan(`${pin.repository}@${pin.digest}`, platform, workDir, distro),
		]),
	);
}

async function main() {
	const { values } = parseArgs({
		options: {
			group: { type: 'string' },
			candidates: { type: 'string' },
			body: { type: 'string' },
			plan: { type: 'string' },
		},
	});
	if (!values.group || !values.candidates || !values.body)
		throw new Error('--group, --candidates and --body are required');
	const targets = targetsOf(values.group);

	const gateHours = gateHoursFromEnv('UPSTREAM_GATE_HOURS', DEFAULT_UPSTREAM_GATE_HOURS);
	const results = JSON.parse(readFileSync(values.candidates, 'utf8'));
	let hcl = readFileSync(BAKE_FILE, 'utf8');
	const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
	const runUrl = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
	const workDir = mkdtempSync(path.join(tmpdir(), 'base-image-upgrades-'));
	const sections = [];
	const newPackagesAll = [];
	const states = [];
	const summary = [`## Package upgrades of ${GROUPS[values.group].image}`, ''];
	try {
		for (const target of targets) {
			const source = results.find((result) => result.source === target.source);
			if (!source) throw new Error(`The candidates have no ${target.source}`);
			const current = parseUpgrades(readVariable(hcl, target.variable), target.op);
			// Without a scan of each platform, no finding does not mean that the image has the fix.
			// For example, a Python update that fails the publisher check has no scans.
			if (!hasScans(source)) {
				summary.push(
					`- \`${target.variable}\`: no change, because \`${target.source}\` has no scan of each platform.`,
				);
				states.push(upgradeState({ source: target.source, current, next: current, findings: [] }));
				continue;
			}
			const scans = target.pin ? await scanBase(hcl, target, workDir) : null;
			const basePackages =
				scans &&
				new Map([...scans].map(([platform, result]) => [platform, new Set(result.packages)]));
			const findings = scopeFindings(source, basePackages, target.removes);
			const lines = (list) =>
				[...new Set(list.map((finding) => `${finding.pkg} ${fixedOf(finding)}\n`))].join('');
			const candidatesIn = (script, input, args = []) =>
				new Map(
					PLATFORMS.map((platform) => [
						platform,
						parseCandidates(input ? runIn(source.pinned, platform, script, { input, args }) : ''),
					]),
				);
			let plan;
			let baseOnly = [];
			const currentSnapshot = target.snapshot ? readVariable(hcl, target.snapshot) : null;
			if (target.snapshot) {
				// The findings of the base must come from a build of the current pins and snapshot.
				const spec = BASE_PINS.find((entry) => entry.pin === target.pin);
				if ((await baseLag(hcl, spec, bakeFileAt)).lags) {
					summary.push(
						`- \`${target.variable}\`: the base is not built from the current pins yet, so a chain PR is due.`,
					);
					states.push(upgradeState({ source: target.source, current, next: current, findings }));
					continue;
				}
				const candidate = toSnapshot(Date.now() - gateMs(gateHours));
				const baseFindings = baseFindingsOf(scans);
				baseOnly = baseFindings;
				plan = planDebian({
					currentSnapshot,
					current,
					baseFindings,
					findings,
					available: candidatesIn(DEBIAN_CANDIDATES, lines([...baseFindings, ...findings]), [
						candidate,
					]),
					candidate,
					imageCreated: Date.parse(imageCreated(source.pinned)),
				});
			} else {
				plan = planUpgrades({
					current,
					findings,
					available: candidatesIn(ALPINE_CANDIDATES, lines(findings)),
					now: Date.now(),
					gateHours,
				});
			}
			const { upgrades, waiting } = plan;
			// On Debian, a finding is in the package gate when the snapshot of now fixes it.
			let gate = findings.filter((finding) =>
				waiting.some((entry) => entry.gate && entry.pkg === finding.pkg),
			);
			if (target.snapshot) {
				const open = baseOnly.filter((finding) => !plan.fixes.includes(finding));
				const now = candidatesIn(DEBIAN_CANDIDATES, lines(open), [toSnapshot(Date.now())]);
				gate = open.filter((finding) => fixedIn(finding, now));
			}
			for (const { pkg, reason } of waiting) summary.push(`- \`${pkg}\` waits: ${reason}.`);
			const snapshotMoved = target.snapshot && plan.snapshot !== currentSnapshot;
			const list = renderUpgrades(upgrades, target.op);
			const changedList = list !== renderUpgrades(current, target.op);
			states.push(
				upgradeState({
					source: target.source,
					current,
					next: upgrades,
					changed: snapshotMoved || changedList,
					findings,
					fixes: snapshotMoved ? plan.fixes : [],
					gate,
					exact: Boolean(target.snapshot),
				}),
			);
			if (!snapshotMoved && !changedList) {
				summary.push(`- \`${target.variable}\`: no change.`);
				continue;
			}
			const snapshotArgs = target.snapshot ? [plan.snapshot] : [];
			const script = target.snapshot ? DEBIAN_NEW_PACKAGES : ALPINE_NEW_PACKAGES;
			const newPackages = [
				...new Set(
					PLATFORMS.flatMap((platform) =>
						upgrades.size > 0
							? runIn(source.pinned, platform, script, {
									args: [...snapshotArgs, ...list.split(' ')],
								})
									.split('\n')
									.filter(Boolean)
							: [],
					),
				),
			];
			hcl = setVariable(hcl, target.variable, list);
			if (snapshotMoved) hcl = setVariable(hcl, target.snapshot, plan.snapshot);
			newPackagesAll.push(...newPackages);
			sections.push(
				renderSection({
					variable: target.variable,
					current,
					next: upgrades,
					// On Debian, a snapshot version can fix only some findings of its package.
					findings: target.snapshot
						? findings.filter((finding) => plan.fixes.some((fix) => keyOf(fix) === keyOf(finding)))
						: findings,
					gateHours,
					op: target.op,
					snapshot: snapshotMoved
						? {
								variable: target.snapshot,
								from: currentSnapshot,
								to: plan.snapshot,
								fixes: plan.fixes,
							}
						: undefined,
				}),
			);
			summary.push(`- \`${target.variable}\`: \`${list || '(empty)'}\`.`);
			if (snapshotMoved) summary.push(`- \`${target.snapshot}\`: \`${plan.snapshot}\`.`);
		}
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}

	if (values.plan) writeFileSync(values.plan, `${JSON.stringify(states, null, 2)}\n`);
	const changed = sections.length > 0;
	const newPackages = [...new Set(newPackagesAll)];
	const reasons =
		newPackages.length > 0
			? [`an upgrade adds packages to the image (${newPackages.join(', ')})`]
			: [];
	if (changed) {
		const body = renderBody(sections, { group: values.group, newPackages, runUrl });
		writeFileSync(BAKE_FILE, hcl);
		writeFileSync(values.body, body);
		summary.push('', '### The upgrades PR', '', body);
	}
	console.log(summary.join('\n'));
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
	if (process.env.GITHUB_OUTPUT) {
		appendFileSync(
			process.env.GITHUB_OUTPUT,
			`changed=${changed}\n${autoMergeOutput({ ready: changed && reasons.length === 0, reasons })}`,
		);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
