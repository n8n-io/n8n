import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import {
	evaluateFilter,
	evaluatePolicy,
	parsePolicyConfig,
	parseSimplePolicyYaml,
} from '@n8n/github-actions/ci-filter';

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
 * conditions below use: status functions, `&&`/`||`, unary `!`, parenthesized
 * grouping, `inputs.*`, `env.*`, and `==`/`!=` against string literals.
 * Anything outside that subset throws, so a condition this evaluator cannot
 * model fails the test instead of passing silently.
 *
 * @param {string} condition - the raw value of a step's `if:` key
 * @param {{ inputs?: Record<string, unknown>, env?: Record<string, string>, jobStatus?: 'success' | 'failure' | 'cancelled' }} context
 * @returns {boolean} true when the step runs, false when the runner skips it
 */
const evaluateStepCondition = (
	condition,
	{ inputs = {}, env = {}, jobStatus = 'success', needs = {}, eventName } = {},
) => {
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

		const envVar = term.match(/^env\.([\w-]+)$/);
		if (envVar) return env[envVar[1]] ?? '';
		if (term === 'github.event_name') return eventName;
		const need = term.match(/^needs\.([\w-]+)\.(result|outputs)(?:\.([\w-]+))?$/);
		if (need) {
			const field = needs[need[1]]?.[need[2]];
			return (need[3] ? field?.[need[3]] : field) ?? '';
		}

		assert.fail(`unsupported term in step condition: "${term}"`);
	};

	const operand = (token) => {
		const trimmed = token.trim();
		const comparison = trimmed.match(/^(.+?)(==|!=)(.+)$/s);
		if (comparison) {
			const [, left, operator, right] = comparison;
			const equal = String(value(left)) === String(value(right));
			return operator === '==' ? equal : !equal;
		}
		if (trimmed.startsWith('!')) return !operand(trimmed.slice(1));
		return Boolean(value(trimmed));
	};

	const evaluateFlat = (expr) =>
		expr
			.split('||')
			.some((disjunct) => disjunct.split('&&').every((conjunct) => operand(conjunct)));

	let expression = String(condition)
		.trim()
		.replace(/^\$\{\{(.*)\}\}$/s, '$1')
		.trim();
	while (/(?<!\w)\(([^()]+)\)/.test(expression)) {
		expression = expression.replace(/(?<!\w)\(([^()]+)\)/, (_, inner) =>
			String(evaluateFlat(inner)),
		);
	}
	assert.doesNotMatch(
		expression.replace(/\w+\(\)/g, ''),
		/[()]/,
		`step condition has unmatched parentheses: "${expression}"`,
	);
	return evaluateFlat(expression);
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

	it('evaluates grouping, unary negation, and env variables', () => {
		const inputs = { skip: true };
		assert.equal(
			evaluateStepCondition("${{ always() && (!inputs.skip || env.KEY == '') }}", {
				inputs,
				env: {},
			}),
			true,
		);
		assert.equal(
			evaluateStepCondition("${{ always() && (!inputs.skip || env.KEY == '') }}", {
				inputs,
				env: { KEY: 'crnts_ci_abc' },
			}),
			false,
		);
	});

	it('rejects a term it cannot model', () => {
		assert.throws(() => evaluateStepCondition('github.event.action'), /unsupported term/);
	});
});

describe('ownership workflow routing', () => {
	const reviews = workflowFile('ci-owners-required-reviews.yml');
	const dispatch = stepNamed(
		reviews,
		'dispatch-review',
		'Evaluate reviews with the caller on master',
	);

	const runDispatch = (
		t,
		{
			branch = 'feature/"$(exit 1)',
			sha = 'abc123def456',
			nodes = [{ number: 123, headRefOid: sha }],
			failure = '',
		} = {},
	) => {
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
if (args.includes('graphql')) {
	const nodes = JSON.parse(process.env.MOCK_NODES);
	for (const node of nodes) {
		process.stdout.write(JSON.stringify(node) + '\\n');
	}
}
`,
			{ mode: 0o755 },
		);
		execFileSync('bash', ['-c', dispatch.run], {
			env: {
				...process.env,
				PATH: `${directory}:${process.env.PATH}`,
				GH_TOKEN: 'test-token',
				GITHUB_REPOSITORY: 'n8n-io/n8n',
				RUN_HEAD_BRANCH: branch,
				RUN_HEAD_SHA: sha,
				MOCK_LOG: log,
				MOCK_NODES: JSON.stringify(nodes),
				MOCK_FAILURE: failure,
			},
		});
		const raw = readFileSync(log, 'utf8').trim();
		return raw ? raw.split('\n').map(JSON.parse) : [];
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

	it('dispatches each open PR matching head branch and commit SHA on master', (t) => {
		const sha = 'abc123def456';
		const [lookup, ...calls] = runDispatch(t, {
			sha,
			nodes: [
				{ number: 123, headRefOid: sha },
				{ number: 999, headRefOid: 'other-sha' },
				{ number: 456, headRefOid: sha },
			],
		});
		assert.ok(lookup.includes('graphql'));
		assert.ok(lookup.includes('--paginate'));
		assert.ok(lookup.includes('owner=n8n-io'));
		assert.ok(lookup.includes('repo=n8n'));
		assert.ok(lookup.includes('branch=feature/"$(exit 1)'));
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

	it('does not dispatch when no open PR matches', (t) => {
		assert.equal(runDispatch(t, { nodes: [{ number: 999, headRefOid: 'other-sha' }] }).length, 1);
	});

	for (const missing of [{ branch: '' }, { sha: '' }]) {
		it(`exits without calling gh when ${Object.keys(missing)[0]} is empty`, (t) => {
			assert.deepEqual(runDispatch(t, missing), []);
		});
	}

	for (const failure of ['graphql', 'POST']) {
		it(`fails when the ${failure} request fails`, (t) => {
			assert.throws(() => runDispatch(t, { failure }));
		});
	}
});

describe('merge queue gates', () => {
	for (const [file, gate, required] of [
		[
			'ci-pr-quality.yml',
			'required-pr-quality-checks',
			['changes', 'check-static-analysis', 'check-knip'],
		],
		['ci-pull-requests.yml', 'required-checks', ['install-and-build', 'format-check']],
	]) {
		const workflow = workflowFile(file);
		const job = workflow.jobs[gate];
		const check = stepNamed(workflow, gate, 'Check required merge queue jobs');
		const needs = Object.fromEntries(job.needs.map((name) => [name, { result: 'skipped' }]));
		for (const name of ['pr-policy', ...required]) {
			assert.ok(job.needs.includes(name), `${gate} needs ${name}`);
			needs[name].result = 'success';
		}
		const queue = { eventName: 'merge_group', needs };
		if (needs['install-and-build']) {
			const outputs = Object.keys(workflow.jobs['install-and-build'].outputs);
			needs['install-and-build'].outputs = Object.fromEntries(outputs.map((key) => [key, 'false']));
		}

		it(`${gate} accepts intentional skips and rejects missing required jobs`, () => {
			assert.match(check.run, /exit 1/);
			assert.equal(evaluateStepCondition(check.if, queue), false);
			for (const name of ['pr-policy', ...required]) {
				for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
					const plan = { ...queue, needs: { ...needs, [name]: { ...needs[name], result } } };
					assert.equal(evaluateStepCondition(job.if, plan), true);
					assert.equal(evaluateStepCondition(check.if, plan), true, `${name}: ${result}`);
				}
			}
		});

		it(`${gate} does not apply the queue policy to review runs`, () => {
			const review = { eventName: 'pull_request', needs: { 'pr-policy': { result: 'skipped' } } };
			assert.equal(evaluateStepCondition(job.if, review), false);
			assert.equal(evaluateStepCondition(check.if, review), false);
		});
	}

	it('requires every selected job but not the review-only jobs', () => {
		const workflow = workflowFile('ci-pull-requests.yml');
		const gate = 'required-checks';
		const check = stepNamed(workflow, gate, 'Check required merge queue jobs');
		const policy = parsePolicyConfig(
			readFileSync(new URL('../ci-filters/pull-requests.yml', import.meta.url), 'utf8'),
		);
		const { results } = evaluatePolicy(
			policy,
			[
				'package.json',
				'packages/@n8n/db/src/index.ts',
				'.github/workflows/ci-pull-requests.yml',
				'turbo.json',
			],
			{
				eventName: 'merge_group',
				repository: 'n8n-io/n8n',
				isFork: false,
				isDraft: false,
				labels: [],
			},
		);
		const needs = {};
		const queue = { eventName: 'merge_group', needs };
		for (const name of workflow.jobs[gate].needs) {
			needs[name] = { result: 'success' };
		}
		needs['install-and-build'].outputs = Object.fromEntries(
			Object.entries(results).map(([key, value]) => [key.replaceAll('-', '_'), String(value)]),
		);
		for (const name of ['e2e', 'e2e-engine', 'e2e-matrix', 'visual-tests', 'dev-server-smoke']) {
			needs[name].result = 'skipped';
		}
		assert.equal(evaluateStepCondition(check.if, queue), false);
		for (const [name, state] of Object.entries(needs)) {
			if (state.result !== 'success') continue;
			state.result = 'skipped';
			assert.equal(evaluateStepCondition(check.if, queue), true, name);
			state.result = 'success';
		}
	});
});

const aggregateCondition =
	"always() && (github.event_name == 'merge_group' || needs.pr-policy.result != 'skipped')";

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
		assert.equal(ci.jobs['required-checks'].if, aggregateCondition);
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
		assertUsesPrPolicy(quality.jobs['check-n8n-node']);
		assertUsesPrPolicy(quality.jobs['check-knip']);
		assertUsesPrPolicy(quality.jobs['check-do-not-merge']);
		assert.equal(quality.jobs['required-pr-quality-checks'].if, aggregateCondition);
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

describe('draft and upper-stack draft PR CI gating', () => {
	const ci = workflowFile('ci-pull-requests.yml');

	it('triggers on ready_for_review so undrafted PRs run full CI and E2E', () => {
		const types = triggersOf(ci).pull_request?.types ?? [];
		assert.deepEqual(types, ['opened', 'synchronize', 'reopened', 'ready_for_review']);
	});

	it('skips all CI jobs on upper-stack drafts unless run-ci is applied', () => {
		const prPolicyIf = ci.jobs['pr-policy'].if;
		assert.match(prPolicyIf, /github\.event_name == 'pull_request'/);
		assert.match(prPolicyIf, /github\.event\.pull_request\.draft == true/);
		assert.match(
			prPolicyIf,
			/!contains\(github\.event\.pull_request\.labels\.\*\.name, 'run-ci'\)/,
		);
		for (const base of ['master', '1.x', '2.x']) {
			assert.ok(prPolicyIf.includes(`base.ref != '${base}'`), `missing ${base} check`);
		}
		for (const prefix of ['release/', 'release-candidate/', 'bundle/']) {
			assert.ok(
				prPolicyIf.includes(`!startsWith(github.event.pull_request.base.ref, '${prefix}')`),
				`missing ${prefix} check`,
			);
		}
		assert.match(ci.jobs['install-and-build'].if, /needs\.pr-policy\.result == 'success'/);
		assert.match(ci.jobs['format-check'].if, /needs\.pr-policy\.result == 'success'/);
		assert.equal(ci.jobs['required-checks'].if, aggregateCondition);
	});

	it('skips E2E jobs on draft PRs unless overridden by force labels', () => {
		const rawPolicy = readFileSync(
			new URL('../ci-filters/pull-requests.yml', import.meta.url),
			'utf8',
		);
		const policy = parsePolicyConfig(rawPolicy);
		const allE2eFiles = [
			'packages/cli/src/workflow-runner.ts',
			'packages/quality/efficiency/memory/idle/test.ts',
		];
		const prContext = {
			eventName: 'pull_request',
			repository: 'n8n-io/n8n',
			isFork: false,
			isDraft: false,
			labels: [],
		};

		// Ready internal PR runs all E2E jobs + docker prep
		const ready = evaluatePolicy(policy, allE2eFiles, prContext).results;
		assert.equal(ready.e2e, true);
		assert.equal(ready['engine-e2e'], true);
		assert.equal(ready['e2e-performance'], true);
		assert.equal(ready['prepare-docker'], true);

		// Draft PR skips all E2E jobs + docker prep
		const draft = evaluatePolicy(policy, allE2eFiles, { ...prContext, isDraft: true }).results;
		assert.equal(draft.e2e, false);
		assert.equal(draft['engine-e2e'], false);
		assert.equal(draft['e2e-performance'], false);
		assert.equal(draft['prepare-docker'], false);

		// Force labels re-enable each E2E job and docker prep on drafts
		for (const [label, filterName] of [
			['force-e2e', 'e2e'],
			['force-engine-e2e', 'engine-e2e'],
			['run-perf-tests', 'e2e-performance'],
		]) {
			const forced = evaluatePolicy(policy, ['README.md'], {
				...prContext,
				isDraft: true,
				labels: [label],
			}).results;
			assert.equal(forced[filterName], true, `${label} should enable ${filterName}`);
			assert.equal(forced['prepare-docker'], true, `${label} should enable prepare-docker`);
		}
	});

	it('grants issues: read to install-and-build for ready_for_review event lookups', () => {
		assert.equal(ci.jobs['install-and-build'].permissions?.issues, 'read');
	});
});

describe('PR CI policy contract (.github/ci-filters/pull-requests.yml)', () => {
	const rawWorkflow = readFileSync(
		new URL('../workflows/ci-pull-requests.yml', import.meta.url),
		'utf8',
	);
	const rawPolicy = readFileSync(
		new URL('../ci-filters/pull-requests.yml', import.meta.url),
		'utf8',
	);
	const policy = parsePolicyConfig(rawPolicy);

	it('parses identically with standard YAML and the zero-dep ci-filter parser', () => {
		assert.deepEqual(parseSimplePolicyYaml(rawPolicy), parse(rawPolicy));
	});

	it('matches every filter key read by ci-pull-requests.yml with zero orphans', () => {
		const referenced = new Set();
		for (const match of rawWorkflow.matchAll(
			/fromJSON\(steps\.ci-filter\.outputs\.results\)(?:\.([a-zA-Z0-9_-]+)|\['([^']+)'\])/g,
		)) {
			referenced.add(match[1] ?? match[2]);
		}
		assert.deepEqual([...referenced].sort(), [...policy.filters.keys()].sort());
	});

	it('does not build Docker on forks for internal-only E2E labels', () => {
		const res = evaluatePolicy(policy, ['README.md'], {
			eventName: 'pull_request',
			repository: 'n8n-io/n8n',
			isFork: true,
			isDraft: false,
			labels: ['force-engine-e2e', 'run-perf-tests'],
		}).results;
		assert.equal(res['engine-e2e'], false);
		assert.equal(res['e2e-performance'], false);
		assert.equal(res['prepare-docker'], false);
	});

	it('keeps the ci-filter action SHA pinned in sync with .github/scripts/package.json', () => {
		const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
		const dep = pkg.devDependencies?.['@n8n/github-actions'] ?? '';
		const depSha = dep.match(/#([0-9a-f]{40})$/)?.[1];
		assert.ok(depSha, `@n8n/github-actions must be pinned to a 40-char SHA, got: ${dep}`);

		for (const file of [
			'ci-pull-requests.yml',
			'ci-pr-quality.yml',
			'ci-instance-ai-evals.yml',
			'util-data-tooling.yml',
		]) {
			const raw = readFileSync(new URL(`../workflows/${file}`, import.meta.url), 'utf8');
			const matches = [...raw.matchAll(/n8n-io\/github-actions\/ci-filter@([0-9a-f]{40})/g)];
			assert.ok(matches.length > 0, `${file} has no pinned ci-filter action reference`);
			for (const [, sha] of matches) {
				assert.equal(
					sha,
					depSha,
					`${file} ci-filter SHA (${sha}) differs from package.json (${depSha})`,
				);
			}
		}
	});
});

describe('release SBOM validation in PR CI', () => {
	const workflow = workflowFile('ci-pull-requests.yml');
	const filterStep = stepNamed(workflow, 'install-and-build', 'Check for relevant changes');
	const policy = parsePolicyConfig(
		readFileSync(new URL(`../../${filterStep.with.config}`, import.meta.url), 'utf8'),
	);

	it('runs live generation when the generator or license pipeline changes', () => {
		const patterns = policy.filters.get('sbom')?.paths;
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
			const patterns = policy.filters.get('sbom')?.paths;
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

	it('uses one resolved commit for verification and release preparation', () => {
		const resolve = workflow.jobs['resolve-release-base'];
		const verify = workflow.jobs['verify-single-instance-npm-full'];
		const create = workflow.jobs['create-release-pr'];
		assert.equal(resolve.outputs.sha, '${{ steps.resolve.outputs.sha }}');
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
			PATH: `${directory}:${process.env.PATH}`,
			BASE_REF: 'release-candidate/2.x',
			GH_RESPONSE: '',
			GITHUB_REPOSITORY: 'n8n-io/n8n',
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
		git('init', '--initial-branch=release-candidate/2.x');
		git('commit', '--allow-empty', '-m', 'Verified base');
		const verifiedSha = git('rev-parse', 'HEAD');
		writeFileSync(
			join(directory, 'gh'),
			`#!/bin/sh
[ "$*" = 'api repos/n8n-io/n8n/commits/release-candidate%2F2.x --jq .sha' ] || exit 1
printf '%s\\n' "$GH_RESPONSE"
`,
			{ mode: 0o755 },
		);
		const resolve = stepNamed(workflow, 'resolve-release-base', 'Resolve base commit');
		assert.throws(() => runStep(resolve), /did not resolve to a commit SHA/);
		env.GH_RESPONSE = verifiedSha;
		runStep(resolve);
		env.BASE_SHA = readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().replace(/^sha=/, '');
		assert.equal(env.BASE_SHA, verifiedSha);

		git('commit', '--allow-empty', '-m', 'Later base');
		assert.notEqual(git('rev-parse', 'release-candidate/2.x'), verifiedSha);
		runStep(stepNamed(workflow, 'create-release-pr', 'Switch to base commit'));
		assert.equal(git('rev-parse', 'HEAD'), verifiedSha);

		const remote = join(directory, 'remote.git');
		git('init', '--bare', remote);
		git('remote', 'add', 'origin', remote);
		git(
			'update-ref',
			'refs/remotes/origin/release-candidate/2.x',
			git('rev-parse', 'release-candidate/2.x'),
		);
		writeFileSync(join(directory, 'version.txt'), '1.0.1');
		runStep(stepNamed(workflow, 'create-release-pr', 'Push the base branch'));
		assert.equal(git('--git-dir', remote, 'rev-parse', 'refs/heads/release/1.0.1'), verifiedSha);
	});
});

describe('test-e2e-reusable.yml', () => {
	const workflow = workflowFile('test-e2e-reusable.yml');
	const shardUpload = stepNamed(workflow, 'test', 'Upload Shard Artifacts');
	const a11yUpload = stepNamed(workflow, 'test', 'Upload Accessibility Report');
	const cancelStep = stepNamed(workflow, 'test', 'Cancel Currents run if workflow is cancelled');
	const revokeStep = stepNamed(workflow, 'test', 'Revoke Currents OIDC credential');

	it('allows a reused schedule but blocks a missing selection before tests start', () => {
		const guard = stepNamed(workflow, 'test', 'Reject missing scheduler plan');
		const rejects = (scheduler) =>
			evaluateStepCondition(
				guard.if
					.replaceAll('matrix.schedulerAttempt', "'1'")
					.replaceAll('github.run_attempt', "'2'"),
				{ inputs: { scheduler } },
			);
		assert.equal(rejects('scheduled'), false);
		assert.equal(rejects(''), true);
	});

	it('filters failures only when a rerun reuses the static matrix', () => {
		const step = stepNamed(workflow, 'test', 'Filter specs to previous-attempt failures');
		const filters = (attempt) =>
			evaluateStepCondition(
				step.if
					.replaceAll('github.run_attempt > 1', 'true')
					.replaceAll('github.run_attempt', "'2'")
					.replaceAll('matrix.staticAttempt', "'" + attempt + "'")
					.replaceAll('matrix.specs', "'a.spec.ts b.spec.ts'"),
			);
		assert.equal(filters('2'), false);
		assert.equal(filters('1'), true);
	});

	it('loads n8n during scheduled image pulls and waits for both before running tests', () => {
		const steps = workflow.jobs.test.steps;
		const index = (name) => steps.indexOf(stepNamed(workflow, 'test', name));
		const start = index('Start scheduled image pulls');
		const load = index('Load n8n image from cache');
		const finish = index('Wait for scheduled image pulls');
		assert.ok(index('Setup Environment') < start);
		assert.ok(start < load && load < finish && finish < index('Run Tests'));
		for (const step of [steps[start], steps[finish]]) {
			assert.equal(evaluateStepCondition(step.if, { inputs: resolveInputs(workflow) }), false);
			assert.equal(evaluateStepCondition(step.if, { inputs: { scheduler: 'scheduled' } }), true);
		}
	});

	describe('skip-shard-upload-when-recording input', () => {
		it('is an optional boolean that defaults to false', () => {
			const { 'skip-shard-upload-when-recording': skipUpload } =
				triggersOf(workflow).workflow_call.inputs;

			assert.ok(skipUpload, 'workflow does not declare a skip-shard-upload-when-recording input');
			assert.equal(skipUpload.type, 'boolean');
			assert.equal(skipUpload.required ?? false, false);
			assert.equal(skipUpload.default, false);
		});
	});

	describe('shard artifact upload', () => {
		it('runs by default even when Currents is recording', () => {
			const inputs = resolveInputs(workflow);

			for (const env of [{}, { CURRENTS_RECORD_KEY: 'crnts_ci_record-key' }]) {
				for (const jobStatus of ['success', 'failure']) {
					assert.equal(
						evaluateStepCondition(shardUpload.if, { inputs, env, jobStatus }),
						true,
						`shard upload must run by default on a ${jobStatus} job`,
					);
				}
			}
		});

		it('runs when skip-shard-upload-when-recording is true but CURRENTS_RECORD_KEY is empty', () => {
			const inputs = resolveInputs(workflow, { 'skip-shard-upload-when-recording': true });

			for (const env of [{}, { CURRENTS_RECORD_KEY: '' }]) {
				for (const jobStatus of ['success', 'failure']) {
					assert.equal(
						evaluateStepCondition(shardUpload.if, { inputs, env, jobStatus }),
						true,
						`shard upload must run on a ${jobStatus} job when not recording`,
					);
				}
			}
		});

		it('is skipped when skip-shard-upload-when-recording is true and Currents is recording', () => {
			const inputs = resolveInputs(workflow, { 'skip-shard-upload-when-recording': true });
			const env = { CURRENTS_RECORD_KEY: 'crnts_ci_record-key' };

			for (const jobStatus of ['success', 'failure']) {
				assert.equal(
					evaluateStepCondition(shardUpload.if, { inputs, env, jobStatus }),
					false,
					`shard upload must be skipped on a ${jobStatus} job when recording`,
				);
			}
		});
	});

	describe('accessibility report upload', () => {
		it('is not gated on Currents recording', () => {
			assert.doesNotMatch(
				String(a11yUpload.if),
				/skip-shard-upload-when-recording|CURRENTS_RECORD_KEY/,
			);
		});

		it('runs on a failed job whether or not Currents is recording', () => {
			for (const callerInputs of [{}, { 'skip-shard-upload-when-recording': true }]) {
				const inputs = resolveInputs(workflow, callerInputs);

				assert.equal(
					evaluateStepCondition(a11yUpload.if, {
						inputs,
						env: { CURRENTS_RECORD_KEY: 'crnts_ci_record-key' },
						jobStatus: 'failure',
					}),
					true,
				);
			}
		});
	});

	describe('Currents cancellation and revocation', () => {
		it('cancels using CURRENTS_RECORD_KEY before revoking the OIDC credential', () => {
			const steps = workflow.jobs.test.steps;
			assert.ok(steps.indexOf(cancelStep) < steps.indexOf(revokeStep));
			assert.equal(
				evaluateStepCondition(cancelStep.if, {
					env: { CURRENTS_RECORD_KEY: 'crnts_ci_record-key' },
					jobStatus: 'cancelled',
				}),
				true,
			);
			assert.equal(
				evaluateStepCondition(cancelStep.if, { env: {}, jobStatus: 'cancelled' }),
				false,
			);
			assert.equal(
				evaluateStepCondition(cancelStep.if, {
					env: { CURRENTS_RECORD_KEY: 'crnts_ci_record-key' },
					jobStatus: 'success',
				}),
				false,
			);
			assert.equal(
				evaluateStepCondition(revokeStep.if, {
					env: { CURRENTS_RECORD_KEY: 'crnts_ci_record-key' },
					jobStatus: 'cancelled',
				}),
				true,
			);
			assert.equal(evaluateStepCondition(revokeStep.if, { env: {}, jobStatus: 'success' }), false);
		});
	});
});

describe('unpublished package handling', () => {
	const releasePublish = workflowFile('release-publish.yml');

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
	});

	it('isolates workflow_dispatch in release-publish.yml to verify-trusted-publishing only', () => {
		const { jobs } = releasePublish;
		assert.equal(
			jobs['verify-trusted-publishing'].if,
			"github.event_name == 'workflow_dispatch' && (github.ref == 'refs/heads/master' || startsWith(github.ref, 'refs/heads/release/'))",
		);
		assert.equal(
			jobs['determine-version-info'].if,
			"github.event_name == 'pull_request' && github.event.pull_request.merged == true",
		);

		for (const [name, job] of Object.entries(jobs)) {
			if (name === 'verify-trusted-publishing' || name === 'determine-version-info') continue;
			const needs = Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : [];
			assert.ok(
				needs.includes('determine-version-info'),
				`Job '${name}' must depend on determine-version-info so workflow_dispatch skips it`,
			);
			if (typeof job.if === 'string' && job.if.includes('always()')) {
				assert.ok(
					job.if.includes('github.event.pull_request.merged == true') ||
						job.if.includes("needs.publish-to-npm.result == 'success'"),
					`Job '${name}' uses always() without guarding against workflow_dispatch`,
				);
			}
		}
	});
});

describe('release volume jobs', () => {
	const { jobs } = workflowFile('release-publish.yml');
	const VOLUME_WORKFLOWS = [
		'release-build-volume-reusable.yml',
		'release-build-volumes-reusable.yml',
		'release-upload-volume-reusable.yml',
		'release-upload-volumes-reusable.yml',
	].map((file) => `./.github/workflows/${file}`);
	const UPLOAD_WORKFLOW = './.github/workflows/release-upload-volume-reusable.yml';
	const UPLOADS_WORKFLOW = './.github/workflows/release-upload-volumes-reusable.yml';

	it('gives each volume upload its own concurrency group', () => {
		const upload = workflowFile('release-upload-volume-reusable.yml').jobs.upload;
		const architectureVolumes = Object.values(
			workflowFile('release-upload-volumes-reusable.yml').jobs,
		)
			.filter((job) => job.uses === UPLOAD_WORKFLOW)
			.map((job) => job.with.volume);
		const volumesOf = (job) => {
			if (job.uses === UPLOAD_WORKFLOW) {
				return [job.with.volume];
			}
			if (job.uses === UPLOADS_WORKFLOW) {
				return architectureVolumes.map((volume) =>
					volume.replaceAll('${{ inputs.volume }}', job.with.volume),
				);
			}
			return [];
		};
		const volumes = Object.values(jobs).flatMap(volumesOf);

		assert.equal(
			upload.concurrency.group,
			'release-volume-upload-${{ inputs.tag }}-${{ inputs.volume }}',
		);
		assert.ok(volumes.length > 0, 'release-publish.yml has no volume upload job');
		assert.deepEqual(
			volumes.filter((volume, index) => volumes.indexOf(volume) !== index),
			[],
			'Two uploads with the same volume share a concurrency group, which cancels a pending upload',
		);
	});

	it('reports each failed volume job as a volume failure', () => {
		const notifyScript = stepNamed({ jobs }, 'notify-on-failure', 'Notify Slack').run;
		const volumeJobPattern = new RegExp(
			notifyScript.match(/all\(\.\[\]; \.key \| test\("([^"]+)"\)\)/)[1],
		);
		const volumeJobNames = Object.keys(jobs).filter(
			(name) => VOLUME_WORKFLOWS.includes(jobs[name].uses) || /-volumes?$/.test(name),
		);

		assert.ok(volumeJobNames.length > 0, 'release-publish.yml has no volume job');
		for (const name of volumeJobNames) {
			assert.ok(
				jobs['notify-on-failure'].needs.includes(name),
				`notify-on-failure must need ${name}`,
			);
			assert.match(name, volumeJobPattern, `the Slack summary must treat ${name} as a volume job`);
		}
	});
});
