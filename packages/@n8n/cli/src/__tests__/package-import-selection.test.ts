import { Config } from '@oclif/core';
import * as fs from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { ApiError, type N8nClient } from '../client';
import PackageImportSelection from '../commands/package/import-selection';

vi.mock('node:fs');

// oclif needs the package root to load the command manifest.
const packageRoot = process.cwd();

interface ImportSelectionFlags {
	json?: boolean;
	selectedSkillIds?: string[];
	deletedSkillIds?: string[];
	file: string;
	selectedProjectId: string;
	selectedWorkflowIds?: string[];
	deletedWorkflowIds?: string[];
	conflictPolicy?: string;
	idPolicy?: string;
	overwriteDeletionPolicy?: string;
}

interface ImportSelectionInternals {
	parse: () => Promise<{ flags: ImportSelectionFlags }>;
	getClient: () => N8nClient;
	output: () => void;
}

function stubCommand(
	flags: ImportSelectionFlags,
	importPackageSelection = vi.fn().mockResolvedValue({ workflows: [] }),
) {
	vi.mocked(fs.existsSync).mockReturnValue(true);
	vi.mocked(fs.readFileSync).mockReturnValue(Buffer.from('pkg'));
	const command = new PackageImportSelection([], {} as Config);
	const internals = command as unknown as ImportSelectionInternals;
	vi.spyOn(internals, 'parse').mockResolvedValue({ flags });
	vi.spyOn(internals, 'getClient').mockReturnValue({
		importPackageSelection,
	} as unknown as N8nClient);
	vi.spyOn(internals, 'output').mockImplementation(() => {});
	return { command, internals, importPackageSelection };
}

describe('package import-selection command', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('outputs saved Skill results in JSON and still exits with an error', async () => {
		const details = {
			skills: [
				{
					sourceSkillId: 'skill',
					localId: 'skill',
					name: 'Guide',
					projectId: 'p1',
					status: 'updated',
				},
			],
			counts: { skills: { created: 0, updated: 1, unchanged: 0, skipped: 0, deleted: 0 } },
		};
		const { command, internals } = stubCommand(
			{ file: '/tmp/export.n8np', selectedProjectId: 'p1', json: true },
			vi.fn().mockRejectedValue(new ApiError(409, 'Import failed', undefined, details)),
		);
		await expect(command.run()).rejects.toMatchObject({ oclif: { exit: 1 } });
		expect(internals.output).toHaveBeenCalledWith(
			{ message: 'Import failed', statusCode: 409, ...details },
			expect.objectContaining({ json: true }),
		);
	});

	it('forwards the selection and options to the client, with the id lists as arrays', async () => {
		const { command, importPackageSelection } = stubCommand({
			file: '/tmp/export.n8np',
			selectedProjectId: 'sp-1',
			selectedWorkflowIds: ['w-1', 'w-2'],
			deletedWorkflowIds: ['w-3'],
			conflictPolicy: 'skip',
			idPolicy: 'source',
			overwriteDeletionPolicy: 'hard-delete',
		});

		await command.run();

		expect(importPackageSelection).toHaveBeenCalledOnce();
		expect(importPackageSelection.mock.calls[0][0]).toStrictEqual({
			buffer: Buffer.from('pkg'),
			filename: 'export.n8np',
		});
		expect(importPackageSelection.mock.calls[0][1]).toStrictEqual({
			preferenceConflictPolicy: undefined,
			deletedPreferenceIds: undefined,
			selectedPreferenceIds: undefined,
			selectedSkillIds: undefined,
			deletedSkillIds: undefined,
			selectedProjectId: 'sp-1',
			selectedWorkflowIds: ['w-1', 'w-2'],
			deletedWorkflowIds: ['w-3'],
			conflictPolicy: 'skip',
			idPolicy: 'source',
			overwriteDeletionPolicy: 'hard-delete',
		});
	});

	it('defaults omitted id lists to an empty selected list and undefined deletes', async () => {
		const { command, importPackageSelection } = stubCommand({
			file: '/tmp/export.n8np',
			selectedProjectId: 'sp-1',
			conflictPolicy: 'new-version',
		});

		await command.run();

		expect(importPackageSelection.mock.calls[0][1]).toStrictEqual({
			preferenceConflictPolicy: undefined,
			deletedPreferenceIds: undefined,
			selectedPreferenceIds: undefined,
			selectedSkillIds: undefined,
			deletedSkillIds: undefined,
			selectedProjectId: 'sp-1',
			selectedWorkflowIds: [],
			deletedWorkflowIds: undefined,
			conflictPolicy: 'new-version',
			idPolicy: undefined,
			overwriteDeletionPolicy: undefined,
		});
	});

	it('defines the enum flags with kebab aliases and the full server option lists', () => {
		const conflictPolicy = PackageImportSelection.flags.conflictPolicy;
		expect(conflictPolicy.aliases).toEqual(['conflict-policy']);
		expect(conflictPolicy.options).toEqual(['new-version', 'fail', 'skip']);
		expect(conflictPolicy.default).toBe('new-version');

		const idPolicy = PackageImportSelection.flags.idPolicy;
		expect(idPolicy.aliases).toEqual(['id-policy']);
		expect(idPolicy.options).toEqual(['source']);
		expect(idPolicy.default).toBeUndefined();

		const deletionPolicy = PackageImportSelection.flags.overwriteDeletionPolicy;
		expect(deletionPolicy.aliases).toEqual(['overwrite-deletion-policy']);
		expect(deletionPolicy.options).toEqual(['archive', 'hard-delete']);
		expect(deletionPolicy.default).toBeUndefined();
	});

	// Use the real parser to verify flag defaults, aliases, and array parsing.
	describe('flag resolution (real parse)', () => {
		async function runWithArgv(argv: string[]) {
			vi.mocked(fs.existsSync).mockReturnValue(true);
			vi.mocked(fs.readFileSync).mockReturnValue(Buffer.from([1, 2, 3]));

			const config = await Config.load(packageRoot);
			const command = new PackageImportSelection(argv, config);
			const internals = command as unknown as ImportSelectionInternals;
			const importPackageSelection = vi.fn().mockResolvedValue({ imported: true });
			vi.spyOn(internals, 'getClient').mockReturnValue({
				importPackageSelection,
			} as unknown as N8nClient);
			vi.spyOn(internals, 'output').mockImplementation(() => {});

			await command.run();
			return importPackageSelection;
		}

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

		it('splits comma-separated id lists into arrays', async () => {
			const importPackageSelection = await runWithArgv([
				'--file=/tmp/export.n8np',
				'--selected-project-id=sp-1',
				'--selected-workflow-ids=w-1,w-2',
				'--deleted-workflow-ids=w-3,w-4',
				'--selected-skill-ids=s-1,s-2',
				'--deleted-skill-ids=s-3,s-4',
			]);

			expect(importPackageSelection).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					selectedWorkflowIds: ['w-1', 'w-2'],
					deletedWorkflowIds: ['w-3', 'w-4'],
					selectedSkillIds: ['s-1', 's-2'],
					deletedSkillIds: ['s-3', 's-4'],
				}),
			);
		});

		it('collects a repeated id flag into an array', async () => {
			const importPackageSelection = await runWithArgv([
				'--file=/tmp/export.n8np',
				'--selected-project-id=sp-1',
				'--selected-workflow-ids=w-1',
				'--selected-workflow-ids=w-2',
				'--selected-skill-ids=s-1',
				'--selected-skill-ids=s-2',
				'--deleted-skill-ids=s-3',
				'--deleted-skill-ids=s-4',
				'--conflict-policy=skip',
				'--id-policy=source',
			]);

			expect(importPackageSelection).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					selectedWorkflowIds: ['w-1', 'w-2'],
					conflictPolicy: 'skip',
					selectedSkillIds: ['s-1', 's-2'],
					deletedSkillIds: ['s-3', 's-4'],
					idPolicy: 'source',
				}),
			);
		});

		it('applies the new-version conflict-policy default and defaults an omitted selection to []', async () => {
			const importPackageSelection = await runWithArgv([
				'--file=/tmp/export.n8np',
				'--selected-project-id=sp-1',
			]);

			expect(importPackageSelection).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					selectedProjectId: 'sp-1',
					selectedWorkflowIds: [],
					conflictPolicy: 'new-version',
				}),
			);
		});

		it.each([
			'workflow-conflict-policy',
			'workflowConflictPolicy',
			'workflow-id-policy',
			'workflowIdPolicy',
			'agent-id-policy',
			'agentIdPolicy',
			'workflow-publishing-policy',
			'workflowPublishingPolicy',
			'agent-publishing-policy',
			'agentPublishingPolicy',
			'publishing-policy',
		])('rejects the unsupported --%s flag', async (flag) => {
			await expect(
				runWithArgv(['--file=/tmp/export.n8np', '--selected-project-id=sp-1', `--${flag}=source`]),
			).rejects.toThrow(/Nonexistent flag/i);
		});

		it('requires the --file flag', async () => {
			const config = await Config.load(packageRoot);
			const command = new PackageImportSelection(['--selected-project-id=sp-1'], config);

			await expect(command.run()).rejects.toThrow(/Missing required flag.*file/i);
		});

		it('requires the --selected-project-id flag', async () => {
			const config = await Config.load(packageRoot);
			const command = new PackageImportSelection(['--file=/tmp/export.n8np'], config);

			await expect(command.run()).rejects.toThrow(
				/Missing required flag.*(selected-project-id|selectedProjectId)/i,
			);
		});
	});
});
