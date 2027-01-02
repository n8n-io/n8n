#!/usr/bin/env tsx
import { writeFileSync } from 'node:fs';

import { parseHelmCliArgs, type HelmStack, type HelmStackInfo } from './helm-helpers';
import { createHelmStack } from './helm-stack';

const colors = {
	reset: '\x1b[0m',
	bright: '\x1b[1m',
	green: '\x1b[32m',
	yellow: '\x1b[33m',
	blue: '\x1b[34m',
	red: '\x1b[31m',
	cyan: '\x1b[36m',
};

const log = {
	info: (msg: string) => console.log(`${colors.blue}ℹ${colors.reset} ${msg}`),
	success: (msg: string) => console.log(`${colors.green}✓${colors.reset} ${msg}`),
	error: (msg: string) => console.error(`${colors.red}✗${colors.reset} ${msg}`),
	header: (msg: string) => console.log(`\n${colors.bright}${colors.cyan}${msg}${colors.reset}\n`),
};

function showHelp() {
	console.log(`
${colors.bright}n8n Helm Stack${colors.reset}

Start n8n via Helm chart in a K3s (lightweight Kubernetes) container.

${colors.yellow}Usage:${colors.reset}
  pnpm stack:helm [options]

${colors.yellow}Options:${colors.reset}
  --profile <name>          Opt-in Helm profile preset: standalone, minimal, multi-main,
                            webhook-processor, s3, or upgrade.
  --example <name>          Chart example to install (default: standalone). The name is a file in
                            charts/n8n/examples, without .yaml. "minimal" is queue mode
                            (PostgreSQL + Redis + one worker).
  --values <path>           Extra Helm values file layered after the example, CI overlay, and profile defaults (repeatable)
  --localstack-s3           Deploy LocalStack S3 inside K3s and configure chart s3.* values against it
  --s3-bucket <name>        S3 bucket name to create in LocalStack S3 (requires --localstack-s3)
  --no-pre-hook             Skip charts/n8n/ci/install/<example>.pre.sh even when it exists
  --expose-main-pods        Expose per-pod NodePort services for each n8n-main replica
  --main-replica-count <n>  Number of n8n-main replicas to expose (requires --expose-main-pods or
                            --profile multi-main; default: 2)
  --expose-webhook-processor Expose n8n-webhook-processor service via NodePort
  --chart-license-secret    Treat the chart as managing N8N_LICENSE_ACTIVATION_KEY / TENANT_ID
  --no-chart-license-secret Pass host/override license env vars via env.shared secretKeyRef instead
  --image <image>           n8n Docker image (default: n8nio/n8n:local). The runner image is the
                            same name with "runners" as the last path segment. With
                            --profile upgrade, selects the previous baseline image instead
                            (default: pinned DEFAULT_UPGRADE_FROM_IMAGE in helm-helpers.ts;
                            override: N8N_HELM_UPGRADE_FROM_IMAGE).
  --upgrade-target-image <image> Candidate n8n image to preload alongside its runner image for
                            in-place helm upgrade testing (default with --profile upgrade:
                            n8nio/n8n:local, or TEST_IMAGE_N8N).
  --chart-ref <ref>         Git branch/tag for n8n-hosting repo (default: the tag pinned in
                            helm-helpers.ts). Needs chart 2.0 or later.
  --chart-repo <url>        Git repo URL (default: https://github.com/n8n-io/n8n-hosting.git)
  --k3s-image <image>       K3s image (default: rancher/k3s:v1.32.2-k3s1)
  --env <KEY=VALUE>         Set environment variable in n8n pods (repeatable)
  --url-file <path>         Write main URL to file when ready (for CI)
  --kubeconfig-file <path>  Write kubeconfig path to file when ready (for CI)
  --info-file <path>        Write full stack JSON metadata to file when ready (for CI)
  --help, -h                Show this help

${colors.yellow}Examples:${colors.reset}
  ${colors.bright}# Start with default local image (standalone)${colors.reset}
  pnpm stack:helm

  ${colors.bright}# Queue mode (PostgreSQL + Redis + one worker)${colors.reset}
  pnpm stack:helm --example minimal

  ${colors.bright}# Multi-main profile (requires Enterprise license env)${colors.reset}
  pnpm stack:helm --profile multi-main

  ${colors.bright}# Dedicated webhook processor profile${colors.reset}
  pnpm stack:helm --profile webhook-processor

  ${colors.bright}# S3 binary storage profile with LocalStack inside K3s (requires Enterprise license env)${colors.reset}
  pnpm stack:helm --profile s3

  ${colors.bright}# E2E test mode (requires INCLUDE_TEST_CONTROLLER image)${colors.reset}
  pnpm stack:helm --env E2E_TESTS=true --env NODE_ENV=development

${colors.yellow}Prerequisites:${colors.reset}
  • Docker with privileged container support
  • helm and kubectl CLIs installed locally
  • n8n and runner Docker images built locally (pnpm build:docker) or available on Docker Hub
  • See HELM-TESTING.md for full requirements
`);
}

async function main() {
	const parsed = parseHelmCliArgs(process.argv.slice(2));

	if (parsed.help) {
		showHelp();
		process.exit(0);
	}

	log.header('Starting n8n Helm Stack');

	const abortController = new AbortController();
	const onSignal = (signalName: NodeJS.Signals) => {
		if (abortController.signal.aborted) {
			log.error(`Received second ${signalName} — exiting immediately`);
			process.exit(signalName === 'SIGINT' ? 130 : 143);
		}
		log.error(`Received ${signalName} during startup — cleaning up...`);
		abortController.abort(new Error(`Startup interrupted by ${signalName}`));
	};
	process.on('SIGINT', onSignal);
	process.on('SIGTERM', onSignal);

	let stack: HelmStack;
	try {
		stack = await createHelmStack({ ...parsed.config, signal: abortController.signal });
	} finally {
		process.off('SIGINT', onSignal);
		process.off('SIGTERM', onSignal);
	}

	try {
		log.header('Stack Ready');
		log.success(`n8n URL: ${colors.bright}${colors.green}${stack.baseUrl}${colors.reset}`);
		if (stack.webhookUrl) {
			log.success(`Webhook URL: ${colors.bright}${colors.green}${stack.webhookUrl}${colors.reset}`);
		}
		if (stack.mainPods.length > 0) {
			for (const pod of stack.mainPods) {
				log.info(`Main pod ${pod.name}: ${colors.bright}${pod.url}${colors.reset}`);
			}
		}
		if (stack.s3) {
			log.info(
				`LocalStack S3: ${colors.bright}${stack.s3.endpoint}${colors.reset} (bucket: ${stack.s3.bucket})`,
			);
		}
		if (stack.upgradeTargetImage) {
			log.info(`Upgrade target image: ${colors.bright}${stack.upgradeTargetImage}${colors.reset}`);
		}
		log.info(`Kubeconfig: ${colors.bright}${stack.kubeConfigPath}${colors.reset}`);

		if (parsed.urlFile) {
			writeFileSync(parsed.urlFile, stack.baseUrl);
			log.info(`URL written to ${parsed.urlFile}`);
		}

		if (parsed.kubeconfigFile) {
			writeFileSync(parsed.kubeconfigFile, stack.kubeConfigPath);
			log.info(`Kubeconfig path written to ${parsed.kubeconfigFile}`);
		}

		if (parsed.infoFile) {
			const info: HelmStackInfo = {
				baseUrl: stack.baseUrl,
				kubeConfigPath: stack.kubeConfigPath,
				example: stack.example,
				profile: stack.profile,
				mainUrls: stack.mainUrls,
				mainPods: stack.mainPods,
				webhookUrl: stack.webhookUrl,
				s3: stack.s3,
				n8nImage: stack.n8nImage,
				upgradeTargetImage: stack.upgradeTargetImage,
				helmChartRepo: stack.helmChartRepo,
				helmChartRef: stack.helmChartRef,
			};
			writeFileSync(parsed.infoFile, JSON.stringify(info, null, 2));
			log.info(`Stack info written to ${parsed.infoFile}`);
		}
	} catch (error) {
		await stack.stop().catch((stopError: unknown) => {
			log.error(
				`Failed to stop stack after startup error: ${stopError instanceof Error ? stopError.message : String(stopError)}`,
			);
		});
		throw error;
	}

	console.log('');
	log.info('Debug with kubectl (context already active):');
	log.info(`  ${colors.bright}kubectl get pods${colors.reset}`);
	log.info(`  ${colors.bright}kubectl logs -l app.kubernetes.io/name=n8n${colors.reset}`);
	console.log('');
	log.info(`Cleanup: ${colors.bright}pnpm --filter n8n-containers stack:helm:clean${colors.reset}`);
	console.log('');
	if (parsed.config.env?.E2E_TESTS === 'true') {
		log.info('Run tests against this instance:');
		log.info(
			`  ${colors.bright}N8N_BASE_URL=${stack.baseUrl} RESET_E2E_DB=true npx playwright test --project=e2e tests/e2e/nodes/code-node-api.spec.ts --workers=1${colors.reset}`,
		);
	}

	// Container stays alive in Docker (Ryuk disabled) — clean up via stack:helm:clean.
}

main().catch((error) => {
	log.error(`Failed to start: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
});
