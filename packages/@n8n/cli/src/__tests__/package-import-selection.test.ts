import { Config } from '@oclif/core';
import * as fs from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { ApiError, type N8nClient } from '../client';
import PackageImportSelection from '../commands/package/import-selection';

vi.mock('node:fs');

// oclif needs the package root to load the command manifest.
const packageRoot = process.cwd();

interface ImportSelectionInternals {
	getClient: () => N8nClient;
	output: () => void;
}

async function setupCommand(
	argv: string[],
	importPackageSelection = vi.fn().mockResolvedValue({ workflows: [] }),
) {
	vi.mocked(fs.existsSync).mockReturnValue(true);
	vi.mocked(fs.readFileSync).mockReturnValue(Buffer.from('pkg'));
	const command = new PackageImportSelection(argv, await Config.load(packageRoot));
	const internals = command as unknown as ImportSelectionInternals;
	vi.spyOn(internals, 'getClient').mockReturnValue({
		importPackageSelection,
	} as unknown as N8nClient);
	vi.spyOn(internals, 'output').mockImplementation(() => {});
	return { command, internals, importPackageSelection };
}

async function runWithArgv(argv: string[]) {
	const { command, importPackageSelection } = await setupCommand(argv);
	await command.run();
	return importPackageSelection;
}

describe('package import-selection command', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('outputs saved Skill results in JSON and still exits with an error', async () => {
		const details = {
			skills: [
				{
					skillId: 'skill',
					name: 'Guide',
					projectId: 'p1',
					status: 'updated',
				},
			],
			counts: { skills: { created: 0, updated: 1, unchanged: 0, skipped: 0, deleted: 0 } },
		};
		const { command, internals } = await setupCommand(
			['--file=/tmp/export.n8np', '--selected-project-id=p1', '--json'],
			vi.fn().mockRejectedValue(new ApiError(409, 'Import failed', undefined, details)),
		);
		await expect(command.run()).rejects.toMatchObject({ oclif: { exit: 1 } });
		expect(internals.output).toHaveBeenCalledWith(
			{ message: 'Import failed', statusCode: 409, ...details },
			expect.objectContaining({ json: true }),
		);
	});

	it('parses Preference selection and explicit removals', async () => {
		const selected = 'b86d323f-c829-4cd9-877e-c34a80cb6dfa';
		const removed = '7dfb1649-a8b9-49bf-bbed-5a3c933584b2';
		const importPackageSelection = await runWithArgv([
			'--file=/tmp/export.n8np',
			'--selected-project-id=team',
			`--selected-preference-ids=${selected}`,
			`--deleted-preference-ids=${removed}`,
			'--preference-conflict-policy=replace',
		]);
		expect(importPackageSelection).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				selectedPreferenceIds: [selected],
				deletedPreferenceIds: [removed],
				preferenceConflictPolicy: 'replace',
			}),
		);
	});

	it('combines repeated and comma-separated IDs and sends the selected policies', async () => {
		const importPackageSelection = await runWithArgv([
			'--file=/tmp/export.n8np',
			'--selected-project-id=sp-1',
			'--selected-workflow-ids=w-1,w-2',
			'--selected-workflow-ids=w-5',
			'--deleted-workflow-ids=w-3,w-4',
			'--selected-skill-ids=s-1,s-2',
			'--selected-skill-ids=s-5',
			'--deleted-skill-ids=s-3,s-4',
			'--deleted-skill-ids=s-6',
			'--conflict-policy=skip',
			'--id-policy=source',
			'--overwrite-deletion-policy=hard-delete',
		]);

		expect(importPackageSelection).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				selectedWorkflowIds: ['w-1', 'w-2', 'w-5'],
				deletedWorkflowIds: ['w-3', 'w-4'],
				conflictPolicy: 'skip',
				selectedSkillIds: ['s-1', 's-2', 's-5'],
				deletedSkillIds: ['s-3', 's-4', 's-6'],
				idPolicy: 'source',
				overwriteDeletionPolicy: 'hard-delete',
			}),
		);
	});

	it('applies the new-version conflict-policy default and defaults an omitted selection to []', async () => {
		const importPackageSelection = await runWithArgv([
			'--file=/tmp/export.n8np',
			'--selected-project-id=sp-1',
		]);

		expect(importPackageSelection).toHaveBeenCalledWith(
			{ buffer: Buffer.from('pkg'), filename: 'export.n8np' },
			expect.objectContaining({
				selectedProjectId: 'sp-1',
				selectedWorkflowIds: [],
				deletedWorkflowIds: undefined,
				deletedSkillIds: undefined,
				selectedSkillIds: undefined,
				idPolicy: undefined,
				overwriteDeletionPolicy: undefined,
				conflictPolicy: 'new-version',
			}),
		);
	});

	it.each(['--publishing-policy=match-source', '--workflow-conflict-policy=fail'])(
		'rejects the unsupported option %s',
		async (option) => {
			await expect(
				runWithArgv(['--file=/tmp/export.n8np', '--selected-project-id=sp-1', option]),
			).rejects.toThrow(/Nonexistent flag/i);
		},
	);

	it.each([
		{
			missing: 'file',
			provided: '--selected-project-id=sp-1',
			error: /Missing required flag.*file/i,
		},
		{
			missing: 'selected-project-id',
			provided: '--file=/tmp/export.n8np',
			error: /Missing required flag.*(selected-project-id|selectedProjectId)/i,
		},
	])('requires --$missing', async ({ provided, error }) => {
		await expect(runWithArgv([provided])).rejects.toThrow(error);
	});
});
