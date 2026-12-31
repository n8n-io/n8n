import { Config } from '@oclif/core';
import * as fs from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';

import type { ExportPackageCounts, N8nClient } from '../client';
import PackageExport from '../commands/package/export';

vi.mock('node:fs');

const mockedWriteFileSync = vi.mocked(fs.writeFileSync);

interface ExportInternals {
	getClient: () => N8nClient;
	succeed: (message: string, ...args: unknown[]) => void;
}

const DEFAULT_COUNTS = {
	workflows: 0,
	folders: 0,
	credentials: 0,
	dataTables: 0,
	variables: 0,
};

async function runExport(argv: string[], counts?: ExportPackageCounts) {
	const command = new PackageExport(argv, await Config.load(process.cwd()));
	const internals = command as unknown as ExportInternals;
	const exportPackage = vi.fn().mockResolvedValue({ archive: Buffer.from('package'), counts });
	vi.spyOn(internals, 'getClient').mockReturnValue({ exportPackage } as unknown as N8nClient);
	const succeed = vi.spyOn(internals, 'succeed').mockImplementation(() => {});
	await command.run();
	return { exportPackage, succeed };
}

describe('package export command', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	it.each([false, true])('parses shared Preferences with project=%s', async (project) => {
		const id = 'b86d323f-c829-4cd9-877e-c34a80cb6dfa';
		const argv = [`--preference-id=${id}`, '--output=/tmp/preferences.n8np'];
		if (project) argv.push('--project-id=team', '--include-preferences=true');
		const counts = { ...DEFAULT_COUNTS, preferences: 1 };
		const { exportPackage, succeed } = await runExport(argv, counts);
		expect(exportPackage).toHaveBeenCalledWith(expect.objectContaining({ preferenceIds: [id] }));
		if (project)
			expect(exportPackage).toHaveBeenCalledWith(
				expect.objectContaining({
					projectIds: ['team'],
					includePreferences: true,
				}),
			);
		expect(succeed).toHaveBeenCalledWith(
			`Exported 1 Preference(s)${project ? ', 1 project(s)' : ''} to /tmp/preferences.n8np`,
			expect.anything(),
			expect.objectContaining({ counts }),
		);
	});

	it.each([false, true])('parses repeated Agent selection with mixed=%s', async (mixed) => {
		const argv = ['--agent-id=agent-1', '--agent-id=agent-2', '--output=/tmp/agents.n8np'];
		if (mixed)
			argv.push(
				'--workflow-id=workflow',
				'--folder-id=folder',
				'--dependency-policy=include-in-package',
				'--version-policy=published-strict',
			);
		const counts = { ...DEFAULT_COUNTS, agents: 3, workflows: 1 };
		const { exportPackage, succeed } = await runExport(argv, counts);
		expect(exportPackage).toHaveBeenCalledWith(
			expect.objectContaining({
				agentIds: ['agent-1', 'agent-2'],
				workflowIds: mixed ? ['workflow'] : [],
				folderIds: mixed ? ['folder'] : [],
				versionPolicy: mixed ? 'published-strict' : 'latest',
				dependencyPolicy: mixed ? 'include-in-package' : 'fail',
			}),
		);
		expect(succeed).toHaveBeenCalledWith(
			'Exported 3 agent(s), 1 workflow(s) to /tmp/agents.n8np',
			expect.anything(),
			expect.objectContaining({ agentIds: ['agent-1', 'agent-2'], counts }),
		);
		expect(mockedWriteFileSync).toHaveBeenCalledWith('/tmp/agents.n8np', Buffer.from('package'));
	});

	it.each([
		{ counts: undefined, summary: '1 agent(s), 0 workflow(s) and 0 folder(s)' },
		{ counts: DEFAULT_COUNTS, summary: '1 agent(s)' },
		{ counts: { ...DEFAULT_COUNTS, agents: 0 }, summary: 'nothing' },
	])('reports Agent exports with counts=$counts', async ({ counts, summary }) => {
		const { succeed } = await runExport(['--agent-id=agent', '--output=/tmp/agent.n8np'], counts);
		expect(succeed).toHaveBeenCalledWith(
			`Exported ${summary} to /tmp/agent.n8np`,
			expect.anything(),
			expect.objectContaining({ agentIds: ['agent'] }),
		);
	});

	describe.each([
		{
			selection: 'workflows and folders',
			args: ['--workflow-id=wf-1', '--folder-id=fld-1'],
			ids: { workflowIds: ['wf-1'], folderIds: ['fld-1'] },
		},
		{
			selection: 'projects',
			args: ['--project-id=p-1', '--project-id=p-2'],
			ids: { projectIds: ['p-1', 'p-2'] },
		},
	])('exporting $selection', ({ args, ids }) => {
		it.each([
			{ includeTags: false, includeVariableValues: true },
			{ includeTags: true, includeVariableValues: false },
		])(
			'forwards tags=$includeTags and variable values=$includeVariableValues',
			async ({ includeTags, includeVariableValues }) => {
				const { exportPackage } = await runExport([
					...args,
					'--output=/tmp/export.n8np',
					`--include-tags=${includeTags}`,
					`--include-variable-values=${includeVariableValues}`,
					'--include-archived=true',
					'--include-preferences=false',
					'--dependency-policy=reference-only',
					'--credential-export-policy=no-values',
					'--version-policy=prefer-published',
				]);
				expect(exportPackage).toHaveBeenCalledWith({
					...ids,
					skillIds: [],
					includeTags,
					includeVariableValues,
					includeArchived: true,
					dependencyPolicy: 'reference-only',
					credentialExportPolicy: 'no-values',
					versionPolicy: 'prefer-published',
				});
				expect(mockedWriteFileSync).toHaveBeenCalledWith(
					'/tmp/export.n8np',
					Buffer.from('package'),
				);
			},
		);
	});

	it.each([
		{
			args: ['--workflow-id=wf-1', '--workflow-id=wf-2'],
			ids: { workflowIds: ['wf-1', 'wf-2'], folderIds: [] },
			counts: { workflows: 2, tags: 2 },
			summary: '2 workflow(s), 2 tag(s)',
		},
		{
			args: ['--folder-id=fld-1'],
			ids: { workflowIds: [], folderIds: ['fld-1'] },
			counts: { workflows: 3, folders: 1 },
			summary: '3 workflow(s), 1 folder(s)',
		},
		{
			args: ['--skill-id=one', '--skill-id=two'],
			ids: { workflowIds: [], folderIds: [], skillIds: ['one', 'two'] },
			counts: { skills: 2 },
			summary: '2 skill(s)',
		},
	])('reports the bundled counts for $summary', async ({ args, ids, counts, summary }) => {
		const { exportPackage, succeed } = await runExport([...args, '--output=/tmp/export.n8np'], {
			...DEFAULT_COUNTS,
			...counts,
		});
		expect(exportPackage).toHaveBeenCalledWith({
			skillIds: [],
			...ids,
			includeVariableValues: true,
			includeTags: true,
			dependencyPolicy: 'fail',
			versionPolicy: 'latest',
		});
		expect(succeed).toHaveBeenCalledWith(
			`Exported ${summary} to /tmp/export.n8np`,
			expect.anything(),
			expect.objectContaining(ids),
		);
	});

	it.each(['agent-id', 'workflow-id', 'folder-id'])(
		'rejects --%s with a project selection',
		async (flag) => {
			const command = new PackageExport(
				[`--${flag}=entity`, '--project-id=project'],
				await Config.load(process.cwd()),
			);
			await expect(command.run()).rejects.toThrow(
				'Provide either --agent-id/--workflow-id/--folder-id or --project-id, not both',
			);
		},
	);

	it('requires at least one selection', async () => {
		await expect(runExport(['--output=/tmp/empty.n8np'])).rejects.toThrow(/at least one/i);
	});

	it('requires project selection for include-skills', async () => {
		await expect(
			runExport(['--skill-id=one', '--include-skills', '--output=/tmp/skills.n8np']),
		).rejects.toThrow('--include-skills requires --project-id');
	});
});
