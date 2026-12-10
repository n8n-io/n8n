import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import type { N8NStack } from 'n8n-containers/stack';
import { nanoid } from 'nanoid';

import {
	assertDistrolessRunner,
	assertPointerCompression,
	type DeploymentProbe,
	runDeploymentCell,
} from './probe';

type StackContainer = N8NStack['containers'][number];

const HOOK_FILE_PATH = '/tmp/cloud-hooks.js';
const HOOK_EVENTS_PATH = '/tmp/cloud-hooks-events.jsonl';

interface CloudSettingsSnapshot {
	ok: boolean;
	status: number;
	rawBody: string;
	settingsMode: string | null;
	deploymentType: string | null;
	n8nMetadata: Record<string, unknown> | null;
}

interface ContainerCloudHooksEnv {
	deploymentType: string | null;
	externalHookFiles: string | null;
}

interface HookEventRecord {
	type: string;
	marker: string | null;
	deploymentType: string | null;
	pointerCompression: boolean | null;
	userId: string | null;
	workflowId: string | null;
	workflowName: string | null;
	executionId: string | null;
	status: string | null;
	finished: boolean | null;
}

interface HookEventsReadResult {
	exists: boolean;
	events: HookEventRecord[];
}

const READ_CLOUD_HOOKS_ENV_SCRIPT = `
process.stdout.write(JSON.stringify({
	deploymentType: process.env.N8N_DEPLOYMENT_TYPE ?? null,
	externalHookFiles: process.env.EXTERNAL_HOOK_FILES ?? null,
}));
`;

const READ_HOOK_EVENTS_SCRIPT = `
const fs = require('node:fs');
const filePath = ${JSON.stringify(HOOK_EVENTS_PATH)};
const exists = fs.existsSync(filePath);
const content = exists ? fs.readFileSync(filePath, 'utf8') : '';
process.stdout.write(JSON.stringify({ exists, content }));
`;

function buildSyntheticCloudHookFile(options: {
	eventsFile: string;
	cloudUserId: string;
	hookMarker: string;
}): string {
	return [
		"const { appendFileSync } = require('node:fs');",
		'',
		`const EVENTS_FILE = ${JSON.stringify(options.eventsFile)};`,
		`const CLOUD_USER_ID = ${JSON.stringify(options.cloudUserId)};`,
		`const HOOK_MARKER = ${JSON.stringify(options.hookMarker)};`,
		'',
		'const record = (event) => {',
		"\tappendFileSync(EVENTS_FILE, JSON.stringify(event) + '\\n');",
		'};',
		'',
		'module.exports = {',
		'\tn8n: {',
		'\t\tready: [',
		'\t\t\tasync function () {',
		'\t\t\t\trecord({',
		"\t\t\t\t\ttype: 'n8n.ready',",
		'\t\t\t\t\tdeploymentType: process.env.N8N_DEPLOYMENT_TYPE ?? null,',
		'\t\t\t\t\tpointerCompression: Boolean(process.config.variables.v8_enable_pointer_compression),',
		'\t\t\t\t\tmarker: HOOK_MARKER,',
		'\t\t\t\t});',
		'\t\t\t},',
		'\t\t],',
		'\t},',
		'\tfrontend: {',
		'\t\tsettings: [',
		'\t\t\tasync function (frontendSettings) {',
		'\t\t\t\tfrontendSettings.n8nMetadata = {',
		'\t\t\t\t\t...(frontendSettings.n8nMetadata ?? {}),',
		'\t\t\t\t\tuserId: CLOUD_USER_ID,',
		'\t\t\t\t\tcloudHooksMarker: HOOK_MARKER,',
		'\t\t\t\t};',
		'\t\t\t\trecord({',
		"\t\t\t\t\ttype: 'frontend.settings',",
		'\t\t\t\t\tdeploymentType: frontendSettings.deployment?.type ?? null,',
		'\t\t\t\t\tuserId: CLOUD_USER_ID,',
		'\t\t\t\t\tmarker: HOOK_MARKER,',
		'\t\t\t\t});',
		'\t\t\t},',
		'\t\t],',
		'\t},',
		'\tworkflow: {',
		'\t\tafterCreate: [',
		'\t\t\tasync function (workflowData) {',
		'\t\t\t\trecord({',
		"\t\t\t\t\ttype: 'workflow.afterCreate',",
		'\t\t\t\t\tworkflowId: workflowData?.id !== undefined && workflowData?.id !== null ? String(workflowData.id) : null,',
		"\t\t\t\t\tworkflowName: typeof workflowData?.name === 'string' ? workflowData.name : null,",
		'\t\t\t\t\tmarker: HOOK_MARKER,',
		'\t\t\t\t});',
		'\t\t\t},',
		'\t\t],',
		'\t\tpostExecute: [',
		'\t\t\tasync function (fullRunData, workflowData, executionId) {',
		'\t\t\t\trecord({',
		"\t\t\t\t\ttype: 'workflow.postExecute',",
		'\t\t\t\t\tworkflowId: workflowData?.id !== undefined && workflowData?.id !== null ? String(workflowData.id) : null,',
		'\t\t\t\t\texecutionId: executionId !== undefined && executionId !== null ? String(executionId) : null,',
		"\t\t\t\t\tstatus: typeof fullRunData?.status === 'string' ? fullRunData.status : null,",
		'\t\t\t\t\tfinished: Boolean(fullRunData?.finished),',
		'\t\t\t\t\tmarker: HOOK_MARKER,',
		'\t\t\t\t});',
		'\t\t\t},',
		'\t\t],',
		'\t},',
		'};',
		'',
	].join('\n');
}

function requireMainContainer(stack: N8NStack): StackContainer {
	const main = stack.findContainers(/-n8n(-main-1)?$/)[0];
	if (!main) {
		throw new Error('Expected a main n8n container in the stack');
	}
	return main;
}

async function readCloudSettings(probe: DeploymentProbe): Promise<CloudSettingsSnapshot> {
	const response = await probe.readSettings();
	const deployment = isRecord(response.data.deployment) ? response.data.deployment : null;

	return {
		ok: response.ok,
		status: response.status,
		rawBody: response.text,
		settingsMode:
			typeof response.data.settingsMode === 'string' ? response.data.settingsMode : null,
		deploymentType: typeof deployment?.type === 'string' ? deployment.type : null,
		n8nMetadata: isRecord(response.data.n8nMetadata) ? response.data.n8nMetadata : null,
	};
}

async function readContainerCloudHooksEnv(
	container: StackContainer,
): Promise<ContainerCloudHooksEnv> {
	const result = await container.exec(['node', '-e', READ_CLOUD_HOOKS_ENV_SCRIPT]);
	if (result.exitCode !== 0) {
		throw new Error(`Failed to read Cloud hooks env from ${container.getName()}: ${result.output}`);
	}
	const parsed: unknown = JSON.parse(result.stdout);
	if (!isRecord(parsed)) {
		throw new Error(
			`Unexpected Cloud hooks env probe output on ${container.getName()}: ${result.stdout.slice(0, 400)}`,
		);
	}
	return {
		deploymentType: typeof parsed.deploymentType === 'string' ? parsed.deploymentType : null,
		externalHookFiles:
			typeof parsed.externalHookFiles === 'string' ? parsed.externalHookFiles : null,
	};
}

function parseHookEventLine(line: string): HookEventRecord {
	const parsed: unknown = JSON.parse(line);
	if (!isRecord(parsed) || typeof parsed.type !== 'string') {
		throw new Error(`Unexpected hook event JSONL line: ${line.slice(0, 400)}`);
	}
	return {
		type: parsed.type,
		marker: typeof parsed.marker === 'string' ? parsed.marker : null,
		deploymentType: typeof parsed.deploymentType === 'string' ? parsed.deploymentType : null,
		pointerCompression:
			typeof parsed.pointerCompression === 'boolean' ? parsed.pointerCompression : null,
		userId: typeof parsed.userId === 'string' ? parsed.userId : null,
		workflowId: typeof parsed.workflowId === 'string' ? parsed.workflowId : null,
		workflowName: typeof parsed.workflowName === 'string' ? parsed.workflowName : null,
		executionId: typeof parsed.executionId === 'string' ? parsed.executionId : null,
		status: typeof parsed.status === 'string' ? parsed.status : null,
		finished: typeof parsed.finished === 'boolean' ? parsed.finished : null,
	};
}

async function readHookEvents(container: StackContainer): Promise<HookEventsReadResult> {
	const result = await container.exec(['node', '-e', READ_HOOK_EVENTS_SCRIPT]);
	if (result.exitCode !== 0) {
		throw new Error(`Failed to read hook events from ${container.getName()}: ${result.output}`);
	}
	const parsed: unknown = JSON.parse(result.stdout);
	if (
		!isRecord(parsed) ||
		typeof parsed.exists !== 'boolean' ||
		typeof parsed.content !== 'string'
	) {
		throw new Error(
			`Unexpected hook events probe output on ${container.getName()}: ${result.stdout.slice(0, 400)}`,
		);
	}
	const events = parsed.content
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		.map(parseHookEventLine);

	return {
		exists: parsed.exists,
		events,
	};
}

test(
	'Cloud mode and external hooks (-pc + distroless)',
	{
		tag: '@cell:CRT-03',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		const runToken = nanoid(10);
		const cloudUserId = `cloud-hooks-user-${runToken}`;
		const hookMarker = `crt-03-${runToken}`;
		const hookFileContent = buildSyntheticCloudHookFile({
			eventsFile: HOOK_EVENTS_PATH,
			cloudUserId,
			hookMarker,
		});

		await runDeploymentCell({
			stack: {
				files: [{ target: HOOK_FILE_PATH, content: hookFileContent }],
				env: {
					N8N_DEPLOYMENT_TYPE: 'cloud',
					EXTERNAL_HOOK_FILES: HOOK_FILE_PATH,
				},
			},
			probe: async ({ probe }) => {
				const settings = await readCloudSettings(probe);
				const webhook = await probe.runWebhook();
				const execution = await probe.readExecution(webhook.workflowId);
				return { settings, webhook, execution };
			},
			check: async ({ stack, probeOutput }) => {
				assertDistrolessRunner(stack);
				await assertPointerCompression(stack);

				const main = requireMainContainer(stack);

				expect(
					probeOutput.settings.ok,
					`Expected GET /rest/settings to succeed (${probeOutput.settings.status}): ${probeOutput.settings.rawBody.slice(0, 400)}`,
				).toBe(true);
				expect(
					probeOutput.settings.settingsMode,
					'Expected authenticated /rest/settings response',
				).toBe('authenticated');
				expect(
					probeOutput.settings.deploymentType,
					'Expected /rest/settings to report deployment.type === "cloud"',
				).toBe('cloud');
				expect(
					probeOutput.settings.n8nMetadata,
					'Expected /rest/settings to include the frontend.settings hook mutation on n8nMetadata',
				).toEqual(
					expect.objectContaining({
						userId: cloudUserId,
						cloudHooksMarker: hookMarker,
					}),
				);

				const containerEnv = await readContainerCloudHooksEnv(main);
				expect(
					containerEnv.deploymentType,
					'Expected N8N_DEPLOYMENT_TYPE to be "cloud" in the n8n container',
				).toBe('cloud');
				expect(
					containerEnv.externalHookFiles,
					`Expected EXTERNAL_HOOK_FILES to point to "${HOOK_FILE_PATH}" in the n8n container`,
				).toBe(HOOK_FILE_PATH);

				expect(
					probeOutput.webhook.responseBody.echo,
					'Expected webhook probe response to echo token',
				).toBe(`probe:${probeOutput.webhook.token}`);
				expect(probeOutput.execution.finished, 'Expected webhook execution to finish').toBe(true);
				expect(
					probeOutput.execution.status,
					'Expected webhook execution to finish with status success',
				).toBe('success');

				// workflow.postExecute runs after execution save, so poll briefly until the event flushes.
				await expect
					.poll(async () => (await readHookEvents(main)).events, {
						message: `Expected hook events file "${HOOK_EVENTS_PATH}" to record workflow.postExecute for execution ${probeOutput.execution.executionId}`,
						timeout: 10_000,
						intervals: [200],
					})
					.toContainEqual(
						expect.objectContaining({
							type: 'workflow.postExecute',
							workflowId: probeOutput.webhook.workflowId,
							executionId: probeOutput.execution.executionId,
							status: 'success',
							finished: true,
							marker: hookMarker,
						}),
					);

				const { exists, events } = await readHookEvents(main);
				expect(
					exists,
					`Expected hook events file "${HOOK_EVENTS_PATH}" to exist inside the n8n container`,
				).toBe(true);
				expect(
					events,
					'Expected frontend.settings hook event to be recorded in Cloud mode',
				).toContainEqual(
					expect.objectContaining({
						type: 'frontend.settings',
						deploymentType: 'cloud',
						userId: cloudUserId,
						marker: hookMarker,
					}),
				);
				expect(
					events,
					'Expected n8n.ready hook to fire in Cloud mode on the -pc container',
				).toContainEqual(
					expect.objectContaining({
						type: 'n8n.ready',
						deploymentType: 'cloud',
						pointerCompression: true,
						marker: hookMarker,
					}),
				);
				expect(
					events,
					`Expected workflow.afterCreate hook to fire for workflow ${probeOutput.webhook.workflowId}`,
				).toContainEqual(
					expect.objectContaining({
						type: 'workflow.afterCreate',
						workflowId: probeOutput.webhook.workflowId,
						marker: hookMarker,
					}),
				);

				const eventTypes = events.map((event) => event.type);
				const readyIndex = eventTypes.indexOf('n8n.ready');
				const afterCreateIndex = eventTypes.indexOf('workflow.afterCreate');
				const postExecuteIndex = eventTypes.indexOf('workflow.postExecute');
				expect(readyIndex, 'Expected n8n.ready to fire before workflow.afterCreate').toBeLessThan(
					afterCreateIndex,
				);
				expect(
					afterCreateIndex,
					'Expected workflow.afterCreate to fire before workflow.postExecute',
				).toBeLessThan(postExecuteIndex);
			},
		});
	},
);
