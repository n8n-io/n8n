import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { evaluateFilter, parseFilters } from '../actions/ci-filter/ci-filter.mjs';

/**
 * Validates the `.github/workflows` YAML that carries logic we cannot see in a
 * dry run. Each test parses the real workflow file, so it fails when someone
 * changes the step it describes.
 *
 * Run with:
 * node --test .github/scripts/workflow-validation.test.mjs
 */

const workflowFile = (name) =>
	parse(readFileSync(new URL(`../workflows/${name}`, import.meta.url), 'utf8'));

/** YAML 1.1 readers fold a bare `on:` key to `true`; the `yaml` package does not. */
const triggersOf = (workflow) => workflow.on ?? workflow[true];

const stepNamed = (workflow, job, name) => {
	const step = workflow.jobs[job].steps.find((candidate) => candidate.name === name);
	assert.ok(step, `workflow has no step named "${name}" in job "${job}"`);
	return step;
};

/**
 * Resolves the inputs a job sees: the caller's values on top of the defaults
 * the workflow declares. An input the caller omits falls back to its default,
 * which is how an absent input and an explicitly empty one become the same
 * value at evaluation time.
 */
const resolveInputs = (workflow, callerInputs = {}) => {
	const declared = triggersOf(workflow).workflow_call.inputs;
	const resolved = Object.fromEntries(
		Object.entries(declared).map(([name, spec]) => [name, spec.default]),
	);

	for (const [name, value] of Object.entries(callerInputs)) {
		assert.ok(name in declared, `workflow does not declare an input named "${name}"`);
		resolved[name] = value;
	}

	return resolved;
};

/**
 * Evaluates the subset of the GitHub Actions expression syntax that the step
 * conditions below use: the status functions, `&&`/`||`, and `==`/`!=` against
 * a string literal. Anything outside that subset throws, so a condition this
 * evaluator cannot model fails the test instead of passing silently.
 *
 * @param {string} condition - the raw value of a step's `if:` key
 * @param {{ inputs?: Record<string, unknown>, jobStatus?: 'success' | 'failure' | 'cancelled' }} context
 * @returns {boolean} true when the step runs, false when the runner skips it
 */
const evaluateStepCondition = (condition, { inputs = {}, jobStatus = 'success' } = {}) => {
	const expression = String(condition)
		.trim()
		.replace(/^\$\{\{(.*)\}\}$/s, '$1')
		.trim();
	// The subset has no grouping, so only the zero-argument status calls may
	// carry parentheses. Anything else would need precedence rules this lacks.
	assert.doesNotMatch(
		expression.replace(/\w+\(\)/g, ''),
		/[()]/,
		`step condition uses grouping this evaluator cannot model: "${expression}"`,
	);

	const value = (token) => {
		const term = token.trim();
		switch (term) {
			case 'always()':
				return true;
			case 'success()':
				return jobStatus === 'success';
			case 'failure()':
				return jobStatus === 'failure';
			case 'cancelled()':
				return jobStatus === 'cancelled';
			case 'true':
				return true;
			case 'false':
				return false;
			default:
				break;
		}

		const literal = term.match(/^'(.*)'$/s);
		if (literal) return literal[1];

		const input = term.match(/^inputs\.([\w-]+)$/);
		if (input) {
			assert.ok(input[1] in inputs, `condition reads an unknown input "${input[1]}"`);
			return inputs[input[1]];
		}

		assert.fail(`unsupported term in step condition: "${term}"`);
	};

	const operand = (token) => {
		const comparison = token.match(/^(.+?)(==|!=)(.+)$/s);
		if (!comparison) return Boolean(value(token));

		const [, left, operator, right] = comparison;
		const equal = String(value(left)) === String(value(right));
		return operator === '==' ? equal : !equal;
	};

	// `&&` binds tighter than `||`, and the subset has no parentheses to nest.
	return expression
		.split('||')
		.some((disjunct) => disjunct.split('&&').every((conjunct) => operand(conjunct)));
};

describe('evaluateStepCondition', () => {
	it('runs an always() step whatever the job status', () => {
		for (const jobStatus of ['success', 'failure', 'cancelled']) {
			assert.equal(evaluateStepCondition('always()', { jobStatus }), true);
		}
	});

	it('runs a failure() step only after a failure', () => {
		assert.equal(evaluateStepCondition('failure()', { jobStatus: 'failure' }), true);
		assert.equal(evaluateStepCondition('failure()', { jobStatus: 'success' }), false);
	});

	it('compares an input against a string literal', () => {
		const inputs = { key: 'abc' };
		assert.equal(evaluateStepCondition("${{ inputs.key == 'abc' }}", { inputs }), true);
		assert.equal(evaluateStepCondition("${{ inputs.key != 'abc' }}", { inputs }), false);
	});

	it('rejects a term it cannot model', () => {
		assert.throws(() => evaluateStepCondition('github.event_name'), /unsupported term/);
	});
});

describe('ownership workflow routing', () => {
	const reviews = workflowFile('ci-owners-required-reviews.yml');
	const dispatch = stepNamed(
		reviews,
		'dispatch-review',
		'Evaluate reviews with the caller on master',
	);

	const runDispatch = (t, { owner = 'n8n-io', numbers = '123\n', failure = '' } = {}) => {
		const directory = mkdtempSync(join(tmpdir(), 'ownership-dispatch-'));
		t.after(() => rmSync(directory, { recursive: true, force: true }));
		const log = join(directory, 'calls.jsonl');
		writeFileSync(log, '');
		writeFileSync(
			join(directory, 'gh'),
			`#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(process.env.MOCK_LOG, JSON.stringify(args) + '\\n');
if (args.includes(process.env.MOCK_FAILURE)) process.exit(1);
if (args.includes('GET')) process.stdout.write(process.env.MOCK_NUMBERS);
`,
			{ mode: 0o755 },
		);
		execFileSync('bash', ['-c', dispatch.run], {
			env: {
				...process.env,
				PATH: `${directory}:${process.env.PATH}`,
				GH_TOKEN: 'test-token',
				GITHUB_REPOSITORY: 'n8n-io/n8n',
				RUN_HEAD_OWNER: owner,
				RUN_HEAD_BRANCH: 'feature/"$(exit 1)',
				MOCK_LOG: log,
				MOCK_NUMBERS: numbers,
				MOCK_FAILURE: failure,
			},
		});
		return readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
	};

	it('uses base-branch callers and keeps the external pins in sync', () => {
		assert.ok(triggersOf(reviews).pull_request_target);
		assert.equal(triggersOf(reviews).pull_request_review, undefined);
		assert.deepEqual(triggersOf(reviews).workflow_run, {
			workflows: ['Util: Notify PR Status'],
			types: ['completed'],
		});
		assert.equal(
			reviews.jobs['dispatch-review'].if,
			"github.event_name == 'workflow_run' && github.event.workflow_run.event == 'pull_request_review'",
		);
		assert.equal(reviews.jobs['required-reviews'].if, "github.event_name != 'workflow_run'");
		assert.match(reviews.jobs['required-reviews'].uses, /ownership-checks\.yml@[a-f0-9]{40}$/);
		assert.equal(reviews.jobs['required-reviews'].with['ownership-comment'], true);
		assert.ok(reviews.jobs['dispatch-review'].steps.every((step) => !step.uses));
	});

	for (const owner of ['n8n-io', 'contributor']) {
		it(`dispatches each open PR from ${owner} on master`, (t) => {
			const [lookup, ...calls] = runDispatch(t, { owner, numbers: '123\n456\n' });
			assert.ok(lookup.includes('--paginate'));
			assert.ok(lookup.includes('state=open'));
			assert.ok(lookup.includes(`head=${owner}:feature/"$(exit 1)`));
			assert.deepEqual(
				calls,
				['123', '456'].map((number) => [
					'api',
					'-X',
					'POST',
					'repos/n8n-io/n8n/actions/workflows/ci-owners-required-reviews.yml/dispatches',
					'-f',
					'ref=master',
					'-f',
					`inputs[pr_number]=${number}`,
				]),
			);
		});
	}

	it('does not dispatch when no open PR matches', (t) => {
		assert.equal(runDispatch(t, { numbers: '' }).length, 1);
	});

	for (const failure of ['GET', 'POST']) {
		it(`fails when the ${failure} request fails`, (t) => {
			assert.throws(() => runDispatch(t, { failure }));
		});
	}
});

describe('automated release PR CI bypass', () => {
	const releasePrConjunction = [
		"github.event.pull_request.user.login == 'n8n-assistant[bot]'",
		"startsWith(github.event.pull_request.head.ref, 'release-pr/')",
		"startsWith(github.event.pull_request.base.ref, 'release/')",
	].join(' && ');
	const compact = (condition) =>
		condition
			.trim()
			.replace(/^\$\{\{(.*)\}\}$/s, '$1')
			.replaceAll(/\s/g, '');

	const assertSkipsReleasePr = (condition) => {
		assert.ok(compact(condition).includes(`!(${compact(releasePrConjunction)})`));
	};
	const assertPassesReleasePr = (condition) => {
		assert.equal(
			compact(condition),
			compact(`github.event_name == 'pull_request' && ${releasePrConjunction}`),
		);
	};
	const assertNeedsPrPolicy = (job) => {
		assert.ok(job.needs === 'pr-policy' || job.needs.includes('pr-policy'));
	};
	const assertUsesPrPolicy = (job) => {
		assertNeedsPrPolicy(job);
		assert.match(job.if, /needs\.pr-policy\.outputs\.skip-ci != 'true'/);
	};

	it('skips the expensive PR jobs and keeps the aggregate checks', () => {
		const policy = workflowFile('ci-pr-policy-reusable.yml');
		assert.equal(policy.jobs.classify.outputs['skip-ci'], '${{ steps.policy.outputs.skip-ci }}');
		assertPassesReleasePr(stepNamed(policy, 'classify', 'Evaluate PR policy').env.SKIP_CI);

		const ci = workflowFile('ci-pull-requests.yml');
		assert.equal(ci.jobs['pr-policy'].uses, './.github/workflows/ci-pr-policy-reusable.yml');
		assertUsesPrPolicy(ci.jobs['install-and-build']);
		assertUsesPrPolicy(ci.jobs['format-check']);
		assert.equal(ci.jobs['required-checks'].if, 'always()');
		assertNeedsPrPolicy(ci.jobs['required-checks']);
		assert.equal(
			stepNamed(ci, 'required-checks', 'Validate required checks').if,
			"needs.pr-policy.outputs.skip-ci != 'true'",
		);
		assert.equal(
			stepNamed(ci, 'required-checks', 'Pass automated release PR').if,
			"needs.pr-policy.outputs.skip-ci == 'true'",
		);

		const quality = workflowFile('ci-pr-quality.yml');
		assert.equal(quality.jobs['pr-policy'].uses, './.github/workflows/ci-pr-policy-reusable.yml');
		assertUsesPrPolicy(quality.jobs.changes);
		assertUsesPrPolicy(quality.jobs['check-knip']);
		assertUsesPrPolicy(quality.jobs['check-do-not-merge']);
		assert.equal(quality.jobs['required-pr-quality-checks'].if, 'always()');
		assertNeedsPrPolicy(quality.jobs['required-pr-quality-checks']);
		assert.equal(
			stepNamed(quality, 'required-pr-quality-checks', 'Validate required checks').if,
			"needs.pr-policy.outputs.skip-ci != 'true'",
		);
		assert.equal(
			stepNamed(quality, 'required-pr-quality-checks', 'Pass automated release PR').if,
			"needs.pr-policy.outputs.skip-ci == 'true'",
		);
	});

	it('skips standalone workflows for automated release PRs', () => {
		assertSkipsReleasePr(workflowFile('docker-build-smoke.yml').jobs.gate.if);
		assertSkipsReleasePr(workflowFile('ci-owners-validation.yml').jobs.validate.if);
	});
});

describe('release SBOM validation in PR CI', () => {
	const workflow = workflowFile('ci-pull-requests.yml');
	const filterStep = stepNamed(workflow, 'install-and-build', 'Check for relevant changes');
	const filters = parseFilters(filterStep.with.filters);

	it('runs live generation when the generator or license pipeline changes', () => {
		const patterns = filters.get('sbom');
		assert.ok(patterns, 'PR CI has no SBOM path filter');
		for (const file of [
			'.github/scripts/package.json',
			'.github/scripts/pnpm-lock.yaml',
			'scripts/licenses/enrich-sbom.mjs',
			'scripts/build-n8n.mjs',
			'.github/actions/setup-nodejs/action.yml',
			'.github/workflows/ci-pull-requests.yml',
			'.github/workflows/sbom-validation-callable.yml',
		]) {
			assert.equal(evaluateFilter([file], patterns), true, file);
		}
		for (const file of ['packages/cli/src/index.ts', '.github/scripts/retry.mjs', 'README.md']) {
			assert.equal(evaluateFilter([file], patterns), false, file);
		}
	});

	for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
		it(`runs live generation when ${file} changes`, () => {
			const patterns = filters.get('sbom');
			assert.ok(patterns, 'PR CI has no SBOM path filter');
			assert.equal(evaluateFilter([file], patterns), true, file);
		});
	}

	it('requires the SBOM check for the same merged commit as the other checks', () => {
		const job = workflow.jobs['validate-sbom'];
		assert.ok(job, 'PR CI has no live SBOM validation job');
		assert.ok(workflow.jobs['required-checks'].needs.includes('validate-sbom'));
		assert.equal(job['continue-on-error'] ?? false, false);
		assert.equal(job.uses, './.github/workflows/sbom-validation-callable.yml');
		assert.equal(job.with.sha, '${{ needs.install-and-build.outputs.commit_sha }}');
		assert.equal(job.if, "needs.install-and-build.outputs.sbom == 'true'");
		assert.equal(
			workflow.jobs['install-and-build'].outputs.sbom,
			'${{ fromJSON(steps.ci-filter.outputs.results).sbom == true }}',
		);
	});

	it('builds the production closure with live license generation and a strict gate', () => {
		const validator = workflowFile('sbom-validation-callable.yml');
		const build = stepNamed(validator, 'validate-sbom', 'Build production deployment artifact');
		assert.equal(build.with['build-command'], 'pnpm build:deploy');
		assert.equal(build.env.N8N_GENERATE_LICENSES, 'true');
		assert.equal(validator.permissions.contents, 'read');
		const gate = stepNamed(validator, 'validate-sbom', 'Gate SBOM on resolved SPDX licenses');
		assert.match(
			gate.run.replaceAll('\\\n', ' '),
			/check-sbom-licenses\.mjs\s+sbom-source\.cdx\.json/,
		);
		assert.equal(gate['continue-on-error'] ?? false, false);
	});

	it('validates the full SHA before checking out the SBOM source without persisted credentials', () => {
		const validator = workflowFile('sbom-validation-callable.yml');
		const steps = validator.jobs['validate-sbom'].steps;
		const validation = stepNamed(validator, 'validate-sbom', 'Validate SBOM source SHA');
		const checkout = stepNamed(validator, 'validate-sbom', 'Checkout SBOM source');

		assert.ok(steps.indexOf(validation) < steps.indexOf(checkout));
		assert.match(validation.run, /\^\[0-9a-f\]\{40\}\$/);
		assert.doesNotMatch(validation.run, /git (fetch|checkout)/);
		assert.equal(checkout.uses, 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1');
		assert.equal(checkout.with.ref, '${{ inputs.sha }}');
		assert.equal(checkout.with['persist-credentials'], false);
	});
});

describe('release PR verification gate', () => {
	const workflow = workflowFile('release-create-pr.yml');

	it('only accepts manual dispatch on 2.x', () => {
		assert.deepEqual(Object.keys(triggersOf(workflow)), ['workflow_dispatch']);
		const step = stepNamed(workflow, 'resolve-release-base', 'Verify the workflow runs on 2.x');
		const run = (ref) =>
			execFileSync('bash', ['-e', '-c', step.run], {
				env: { ...process.env, GITHUB_REF: ref },
				stdio: 'pipe',
			});
		assert.doesNotThrow(() => run('refs/heads/2.x'));
		assert.throws(() => run('refs/heads/master'), { status: 1 });
	});

	it('requires successful verification before creating the PR', () => {
		const create = workflow.jobs['create-release-pr'];
		assert.ok(create.needs.includes('verify-single-instance-npm-full'));
		assert.equal(create.if ?? 'success()', 'success()');
		assert.ok(workflow.jobs['approve-and-automerge'].needs.includes('create-release-pr'));
	});

	it('fails release preparation on findings from all packages on the release base', () => {
		const verify = workflow.jobs['verify-single-instance-npm-full'];
		assert.equal(verify.uses, './.github/workflows/test-single-instance-npm.yml');
		assert.equal(verify.with.scope, 'all');
		assert.equal(verify.with.blocking, true);
		assert.equal(verify.with['base-branch'], '${{ needs.resolve-release-base.outputs.sha }}');
		assert.equal(verify['continue-on-error'] ?? false, false);
	});

	it('uses one resolved commit from 2.x for verification and release preparation', () => {
		const resolve = workflow.jobs['resolve-release-base'];
		const verify = workflow.jobs['verify-single-instance-npm-full'];
		const create = workflow.jobs['create-release-pr'];
		assert.equal(resolve.outputs.sha, '${{ steps.resolve.outputs.sha }}');
		assert.equal(
			resolve.steps.find((step) => step.uses?.startsWith('actions/checkout@')).with.ref,
			'2.x',
		);
		assert.ok(verify.needs.includes('resolve-release-base'));
		assert.ok(create.needs.includes('resolve-release-base'));
		for (const name of ['Switch to base commit', 'Push the base branch']) {
			assert.equal(
				stepNamed(workflow, 'create-release-pr', name).env.BASE_SHA,
				verify.with['base-branch'],
			);
		}
	});

	it('keeps the verified commit when the selected branch advances', (t) => {
		const directory = mkdtempSync(join(tmpdir(), 'release-base-'));
		t.after(() => rmSync(directory, { recursive: true, force: true }));
		const env = {
			...process.env,
			GIT_AUTHOR_NAME: 'Test User',
			GIT_AUTHOR_EMAIL: 'test@example.com',
			GIT_COMMITTER_NAME: 'Test User',
			GIT_COMMITTER_EMAIL: 'test@example.com',
			GITHUB_OUTPUT: join(directory, 'output'),
			NEXT_RELEASE: '1.0.1',
		};
		const git = (...args) =>
			execFileSync('git', args, {
				cwd: directory,
				env,
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'pipe'],
			}).trim();
		const runStep = (step) =>
			execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], {
				cwd: directory,
				env,
				stdio: 'pipe',
			});
		git('init', '--initial-branch=selected-base');
		git('commit', '--allow-empty', '-m', 'Verified base');
		const verifiedSha = git('rev-parse', 'HEAD');
		runStep(stepNamed(workflow, 'resolve-release-base', 'Resolve base commit'));
		env.BASE_SHA = readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().replace(/^sha=/, '');
		assert.equal(env.BASE_SHA, verifiedSha);

		git('commit', '--allow-empty', '-m', 'Later base');
		assert.notEqual(git('rev-parse', 'selected-base'), verifiedSha);
		runStep(stepNamed(workflow, 'create-release-pr', 'Switch to base commit'));
		assert.equal(git('rev-parse', 'HEAD'), verifiedSha);

		const remote = join(directory, 'remote.git');
		git('init', '--bare', remote);
		git('remote', 'add', 'origin', remote);
		git('update-ref', 'refs/remotes/origin/selected-base', git('rev-parse', 'selected-base'));
		writeFileSync(join(directory, 'version.txt'), '1.0.1');
		runStep(stepNamed(workflow, 'create-release-pr', 'Push the base branch'));
		assert.equal(git('--git-dir', remote, 'rev-parse', 'refs/heads/release/1.0.1'), verifiedSha);
	});
});

describe('v2 npm release metadata', () => {
	const workflow = workflowFile('release-publish.yml');
	const step = stepNamed(
		workflow,
		'update-npm-metadata',
		'Deprecate the version and update latest',
	);
	const run = (latest, deprecateStatus = '0') =>
		execFileSync(
			'bash',
			[
				'--noprofile',
				'--norc',
				'-eo',
				'pipefail',
				'-c',
				`npm() {
					case "$1" in
						view) [[ "$*" == 'view n8n dist-tags.latest --prefer-online' ]] && printf '%s\\n' "$LATEST" ;;
						deprecate) printf '%s\\n' "$*"; return "$DEPRECATE_STATUS" ;;
						dist-tag) printf '%s\\n' "$*" ;;
						*) return 1 ;;
					esac
				}
				${step.run}`,
			],
			{
				env: {
					...process.env,
					VERSION: '2.50.10',
					LATEST: latest,
					DEPRECATE_STATUS: deprecateStatus,
				},
				encoding: 'utf8',
			},
		);
	const deprecation =
		'deprecate n8n@2.50.10 The n8n npm package is deprecated since v3 and only receives security fixes. Use our one-line Docker install instead: https://docs.n8n.io/deploy/host-n8n ';
	const promotion = 'dist-tag add n8n@2.50.10 latest';

	it('runs after npm publish and reports failures', () => {
		assert.ok(workflow.jobs['update-npm-metadata'].needs.includes('publish-to-npm'));
		assert.ok(workflow.jobs['create-github-release'].needs.includes('update-npm-metadata'));
		assert.ok(workflow.jobs['notify-on-failure'].needs.includes('update-npm-metadata'));
	});

	it('deprecates the exact version before moving latest', () => {
		assert.equal(run('2.50.9'), `${deprecation}\n${promotion}\n`);
	});

	it('leaves latest in place when it already points to the release', () => {
		assert.equal(run('2.50.10'), `${deprecation}\n`);
	});

	it('deprecates the release without moving latest backwards', () => {
		for (const latest of ['2.50.11', '3.0.0']) {
			assert.deepEqual(run(latest).trim().split('\n'), [
				deprecation,
				`Skipping npm latest update: ${latest} is newer than 2.50.10.`,
			]);
		}
	});

	it('does not move latest if deprecation fails', () => {
		assert.throws(() => run('2.50.9', '1'), { status: 1, stdout: `${deprecation}\n` });
	});

	it('fails without moving latest if the registry returns no version', () => {
		assert.throws(() => run(''), {
			status: 1,
			stdout: `${deprecation}\n::error::Cannot determine the current npm latest version for n8n.\n`,
		});
	});
});

it('blocks stale v2 Git and Docker tag updates but allows retries of the current release', (t) => {
	const directory = mkdtempSync(join(tmpdir(), 'v2-pointer-'));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const env = {
		...process.env,
		GIT_AUTHOR_NAME: 'Test User',
		GIT_AUTHOR_EMAIL: 'test@example.com',
		GIT_COMMITTER_NAME: 'Test User',
		GIT_COMMITTER_EMAIL: 'test@example.com',
	};
	const run = (command, args, overrides = {}) =>
		execFileSync(command, args, {
			cwd: directory,
			env: { ...env, ...overrides },
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		}).trim();
	const git = (...args) => run('git', args);
	git('init');
	git('init', '--bare', 'remote.git');
	git('remote', 'add', 'origin', join(directory, 'remote.git'));
	for (const version of ['2.50.4', '2.50.5']) {
		git('commit', '--allow-empty', '-m', version);
		git('tag', `n8n@${version}`);
	}
	git('push', 'origin', '--tags');

	const script = fileURLToPath(new URL('./move-track-tag.mjs', import.meta.url));
	const move = (version) => run(process.execPath, [script], { TRACK: 'v2', VERSION_TAG: version });
	move('n8n@2.50.4');
	move('n8n@2.50.5');
	assert.throws(() => move('n8n@2.50.4'), { status: 1 });
	assert.doesNotThrow(() => move('n8n@2.50.5'));
	assert.equal(
		git('ls-remote', 'origin', 'refs/tags/v2').split('\t')[0],
		git('rev-parse', 'n8n@2.50.5'),
	);

	const verify = stepNamed(
		workflowFile('release-publish-post-release.yml'),
		'push-new-release-to-channel',
		'Verify the current v2 pointer',
	);
	const verifyDocker = () => run('bash', ['-e', '-c', verify.run]);
	git('checkout', '--detach', 'n8n@2.50.4');
	assert.throws(verifyDocker, { status: 1 });
	git('checkout', '--detach', 'n8n@2.50.5');
	assert.doesNotThrow(verifyDocker);
});

describe('test-e2e-reusable.yml', () => {
	const workflow = workflowFile('test-e2e-reusable.yml');
	const shardUpload = stepNamed(workflow, 'test', 'Upload Shard Artifacts');
	const a11yUpload = stepNamed(workflow, 'test', 'Upload Accessibility Report');

	describe('currents-record-key input', () => {
		it('is an optional string that defaults to an empty value', () => {
			const { 'currents-record-key': recordKey } = triggersOf(workflow).workflow_call.inputs;

			assert.ok(recordKey, 'workflow does not declare a currents-record-key input');
			assert.equal(recordKey.type, 'string');
			assert.equal(recordKey.required ?? false, false);
			assert.equal(recordKey.default, '');
		});
	});

	describe('shard artifact upload', () => {
		it('runs when the caller passes no record key', () => {
			const inputs = resolveInputs(workflow);

			for (const jobStatus of ['success', 'failure']) {
				assert.equal(
					evaluateStepCondition(shardUpload.if, { inputs, jobStatus }),
					true,
					`shard upload must run on a ${jobStatus} job when no record key is passed`,
				);
			}
		});

		it('runs when the caller passes an empty record key', () => {
			const inputs = resolveInputs(workflow, { 'currents-record-key': '' });

			assert.equal(evaluateStepCondition(shardUpload.if, { inputs }), true);
		});

		it('is skipped when the caller passes a record key', () => {
			const inputs = resolveInputs(workflow, { 'currents-record-key': 'record-key-value' });

			for (const jobStatus of ['success', 'failure']) {
				assert.equal(
					evaluateStepCondition(shardUpload.if, { inputs, jobStatus }),
					false,
					`shard upload must be skipped on a ${jobStatus} job when a record key is passed`,
				);
			}
		});
	});

	describe('accessibility report upload', () => {
		it('is not gated on the record key', () => {
			assert.doesNotMatch(String(a11yUpload.if), /currents-record-key/);
		});

		it('runs on a failed job whether or not a record key is passed', () => {
			for (const callerInputs of [{}, { 'currents-record-key': 'record-key-value' }]) {
				const inputs = resolveInputs(workflow, callerInputs);

				assert.equal(evaluateStepCondition(a11yUpload.if, { inputs, jobStatus: 'failure' }), true);
			}
		});
	});
});

describe('unpublished package handling', () => {
	const scheduledCheck = workflowFile('ci-detect-new-packages.yml');
	const releasePublish = workflowFile('release-publish.yml');

	it('checks unpublished packages every two hours on Mondays and Tuesdays', () => {
		const check = stepNamed(scheduledCheck, 'detect-new-packages', 'Check unpublished packages');
		const notify = stepNamed(
			scheduledCheck,
			'detect-new-packages',
			'Notify Developer Platform alerts channel',
		);

		assert.deepEqual(triggersOf(scheduledCheck).schedule, [{ cron: '15 */2 * * 1-2' }]);
		assert.match(check.run, /detect-new-packages\.mjs --report-only --strict/);
		assert.equal(notify.if, "steps.detect.outputs.packages != '[]'");
		assert.match(notify.run, /--channel '#alerts-developer-platforms'/);
		assert.ok(notify.run.includes(String.raw`\(.name)`));
		assert.ok(notify.run.includes(String.raw`\(.path)`));
		assert.match(notify.run, /\/actions\/workflows\/release-publish-new-package\.yml\|/);
		assert.match(notify.run, /\/actions\/runs\/.*\|View the check>/);
	});

	it('uses a setup-only dist-tag for the initial publish', () => {
		const setup = workflowFile('release-publish-new-package.yml');
		const publish = stepNamed(setup, 'publish-to-npm', 'Publish throwaway package version');

		assert.equal(publish.if, "steps.registry.outputs.exists == 'false'");
		assert.equal(publish['working-directory'], '${{ inputs.package-path }}');
		assert.match(publish.run, /pnpm publish --access public --tag tp-setup --no-git-checks/);
	});

	it('keeps unpublished package setup out of the release workflow', () => {
		const publish = releasePublish.jobs['publish-to-npm'];

		assert.equal(releasePublish.jobs['setup-trusted-publishing'], undefined);
		assert.deepEqual(publish.needs, ['determine-version-info']);
		assert.equal(publish.if, 'github.event.pull_request.merged == true');
		assert.equal(
			publish.steps.some((step) => step.run?.includes('detect-new-packages.mjs')),
			false,
		);
	});
});
