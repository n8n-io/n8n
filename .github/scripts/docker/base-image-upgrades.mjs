#!/usr/bin/env node
/**
 * Upgrades the inherited OS packages of n8nio/base that have a fix, before a
 * new digest of the OS image comes, and without a full upgrade of the OS.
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
 * and it does not fail when the repository publishes a newer `-rN`. A change
 * of the list opens the upgrades PR. The merge changes an input of the base,
 * so master builds the base again, and the chain PR pins it. When a new
 * digest of the OS image has the fix, the package leaves the list.
 *
 * Usage: node base-image-upgrades.mjs --candidates <json> --body <file>
 * Needs docker and trivy. Reads the hours of the package gate from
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
	readPin,
	scan,
} from './base-image-candidates.mjs';
import { baseDistro, commitOf, bakeFileAt, readVariable } from './base-image-chain-pr.mjs';
import { autoMergeOutput, renderAutoMerge } from './base-image-pin-pr.mjs';

const BAKE_FILE = 'docker/docker-bake.hcl';
export const UPGRADES_BRANCH = 'base-image-refresh/upgrades';

/** The bases whose inherited packages get upgrades, with the bake variable of their list. */
export const UPGRADE_TARGETS = [
	{ pin: 'RUNTIME_IMAGE', source: 'ALPINE_IMAGE', variable: 'ALPINE_UPGRADES' },
];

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

const keyOf = (finding) => `${finding.id} ${finding.pkg}`;

/** The upgrades of a bake variable (`pkg>=version pkg>=version`), as a map of package to version. */
export function parseUpgrades(value) {
	const upgrades = new Map();
	for (const entry of value.split(/\s+/).filter(Boolean)) {
		const match = /^([^\s>=]+)>=(\S+)$/.exec(entry);
		if (!match) throw new Error(`${entry} is not <package>>=<version>`);
		upgrades.set(match[1], match[2]);
	}
	return upgrades;
}

/** The value of an upgrades bake variable, sorted by package so the same list gives the same text. */
export const renderUpgrades = (upgrades) =>
	[...upgrades]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([pkg, version]) => `${pkg}>=${version}`)
		.join(' ');

/** Sets the default of a plain string variable of the bake file, which must be there once. */
export function setVariable(hcl, name, value) {
	const line = new RegExp(`^(variable "${name}" \\{\\s*default = ")[^"]*("\\s*\\})`, 'gm');
	const count = [...hcl.matchAll(line)].length;
	if (count !== 1) throw new Error(`${BAKE_FILE} has ${count} plain string defaults for ${name}`);
	return hcl.replace(line, (_, start, end) => `${start}${value}${end}`);
}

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
 */
export function scopeFindings(source, basePackages) {
	const findings = new Map();
	for (const platform of source.platforms) {
		const packages = basePackages.get(platform.platform);
		if (!packages) continue;
		for (const finding of pinnedFindings(platform)) {
			if (!packages.has(finding.pkg)) continue;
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
		if (found.some((entry) => !entry || !fixes.every((fixed) => entry.fixed.includes(fixed)))) {
			reason = 'the repository has no version with the fix';
		} else if (new Set(found.map((entry) => entry.version)).size > 1) {
			reason = `the platforms have different versions (${found.map((entry) => entry.version).join(', ')})`;
		} else if (found.some((entry) => now - entry.builtAt < gateMs(gateHours))) {
			reason = `\`${found[0].version}\` is in the ${gateHours}-hour package gate`;
		}
		if (!reason) {
			upgrades.set(pkg, found[0].version);
			continue;
		}
		if (current.has(pkg)) upgrades.set(pkg, current.get(pkg));
		waiting.push({ pkg, reason });
	}
	return { upgrades, waiting };
}

/** The changes from the `current` list to the `next` list. */
export function diffUpgrades(current, next) {
	return {
		added: [...next].filter(([pkg]) => !current.has(pkg)),
		changed: [...next].filter(([pkg, version]) => current.has(pkg) && current.get(pkg) !== version),
		removed: [...current].filter(([pkg]) => !next.has(pkg)),
	};
}

/** The Markdown body of the upgrades PR. */
export function renderBody({ variable, current, next, findings, newPackages, runUrl, gateHours }) {
	const { added, changed, removed } = diffUpgrades(current, next);
	const reasons =
		newPackages.length > 0
			? [`an upgrade adds packages to the image (${newPackages.join(', ')})`]
			: [];
	const lines = [
		`This PR upgrades inherited OS packages of \`n8nio/base\` that have a fix in the OS repository. The OS image has no new digest with the fix yet. It changes \`${variable}\` in \`docker/docker-bake.hcl\`. After the merge, master builds the base again, and the chain PR pins it.`,
		'',
		renderAutoMerge({ ready: reasons.length === 0, reasons }),
		'',
		`Each version passed the ${gateHours}-hour package gate on each platform.`,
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
				const from = current.has(pkg) ? `\`>=${current.get(pkg)}\` → ` : '';
				return `| \`${pkg}\` | ${from}\`>=${version}\` | ${ids.join(', ')} |`;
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
	lines.push(`_Opened by \`sec-base-image-refresh.yml\` ([run](${runUrl}))._`);
	return `${lines.join('\n')}\n`;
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

async function main() {
	const { values } = parseArgs({
		options: { candidates: { type: 'string' }, body: { type: 'string' } },
	});
	if (!values.candidates || !values.body) throw new Error('--candidates and --body are required');

	const gateHours = gateHoursFromEnv('UPSTREAM_GATE_HOURS', DEFAULT_UPSTREAM_GATE_HOURS);
	const results = JSON.parse(readFileSync(values.candidates, 'utf8'));
	let hcl = readFileSync(BAKE_FILE, 'utf8');
	const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
	const runUrl = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
	const workDir = mkdtempSync(path.join(tmpdir(), 'base-image-upgrades-'));
	const bodies = [];
	const reasons = [];
	const summary = ['## Package upgrades of n8nio/base', ''];
	try {
		for (const target of UPGRADE_TARGETS) {
			const source = results.find((result) => result.source === target.source);
			if (!source) throw new Error(`The candidates have no ${target.source}`);
			const pin = readPin(hcl, target.pin);
			const builtFrom = commitOf(pin.ref);
			const distro = builtFrom ? baseDistro(await bakeFileAt(builtFrom), target.source) : null;
			const basePackages = new Map(
				PLATFORMS.map((platform) => [
					platform,
					new Set(scan(`${pin.repository}@${pin.digest}`, platform, workDir, distro).packages),
				]),
			);
			const findings = scopeFindings(source, basePackages);
			const input = [
				...new Set(findings.map((finding) => `${finding.pkg} ${fixedOf(finding)}\n`)),
			].join('');
			const available = new Map(
				PLATFORMS.map((platform) => [
					platform,
					parseCandidates(
						findings.length > 0 ? runIn(source.pinned, platform, ALPINE_CANDIDATES, { input }) : '',
					),
				]),
			);
			const current = parseUpgrades(readVariable(hcl, target.variable));
			const { upgrades, waiting } = planUpgrades({
				current,
				findings,
				available,
				now: Date.now(),
				gateHours,
			});
			for (const { pkg, reason } of waiting) summary.push(`- \`${pkg}\` waits: ${reason}.`);
			if (renderUpgrades(upgrades) === renderUpgrades(current)) {
				summary.push(`- \`${target.variable}\`: no change.`);
				continue;
			}
			const newPackages = [
				...new Set(
					PLATFORMS.flatMap((platform) =>
						upgrades.size > 0
							? runIn(source.pinned, platform, ALPINE_NEW_PACKAGES, {
									args: renderUpgrades(upgrades).split(' '),
								})
									.split('\n')
									.filter(Boolean)
							: [],
					),
				),
			];
			if (newPackages.length > 0)
				reasons.push(`an upgrade adds packages to the image (${newPackages.join(', ')})`);
			hcl = setVariable(hcl, target.variable, renderUpgrades(upgrades));
			bodies.push(
				renderBody({
					variable: target.variable,
					current,
					next: upgrades,
					findings,
					newPackages,
					runUrl,
					gateHours,
				}),
			);
			summary.push(`- \`${target.variable}\`: \`${renderUpgrades(upgrades) || '(empty)'}\`.`);
		}
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}

	const changed = bodies.length > 0;
	if (changed) {
		writeFileSync(BAKE_FILE, hcl);
		writeFileSync(values.body, bodies.join('\n'));
		summary.push('', '### The upgrades PR', '', ...bodies);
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
