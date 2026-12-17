import { mkdirSync, rmSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_SLOT, parseTopology, saveTopology } from '../src/config/env-yaml';
import { envsDir } from '../src/config/paths';
import { envPaths } from '../src/environment';
import { preferredSlot, slotChoices, wizard } from '../src/commands/wizard';
import { ask, type Choice, select } from '../src/ui/prompt';

// Each prompt answers with its default, or with its first choice.
vi.mock('../src/ui/prompt', () => ({
	select: vi.fn(
		async (_message: string, choices: Array<Choice<unknown>>, initialValue?: unknown) =>
			initialValue ?? choices[0].value,
	),
	ask: vi.fn(async (_message: string, options: { defaultValue?: string }) => options.defaultValue),
	confirm: vi.fn(async () => true),
	multiselect: vi.fn(),
	intro: vi.fn(),
	note: vi.fn(),
	outro: vi.fn(),
}));

afterEach(() => {
	rmSync(envsDir(), { recursive: true, force: true });
	vi.clearAllMocks();
});

function saveEnv(name: string, slot: number) {
	const paths = envPaths(name);
	mkdirSync(paths.root, { recursive: true });
	saveTopology(paths.envYaml, parseTopology({ name, slot }));
}

function portsPrompt() {
	return vi.mocked(select).mock.calls.find(([message]) => message === 'Ports');
}

describe('wizard ports', () => {
	it('should prefer the lowest free slot that is not slot 0', () => {
		expect(preferredSlot(new Map())).toBe(1);
		expect(preferredSlot(new Map([[0, ['a']]]))).toBe(1);
		expect(
			preferredSlot(
				new Map([
					[1, ['a']],
					[2, ['b']],
				]),
			),
		).toBe(3);
	});

	it('should use slot 0 when no other slot is free', () => {
		const used = new Map(Array.from({ length: MAX_SLOT }, (_, i) => [i + 1, [`e${i + 1}`]]));
		expect(preferredSlot(used)).toBe(0);
		used.set(0, ['e0']);
		expect(preferredSlot(used)).toBe(0);
	});

	it('should offer the default ports and the own ports of the first free slot', () => {
		expect(slotChoices(new Map())).toEqual([
			{ value: 0, label: 'Default ports (slot 0)', hint: 'editor on port 5678' },
			{
				value: 1,
				label: 'Own ports (slot 1)',
				hint: 'runs next to other environments, editor on port 6678',
			},
		]);
	});

	it('should name the environments that use the default ports', () => {
		const choices = slotChoices(
			new Map([
				[0, ['a', 'b']],
				[1, ['c']],
			]),
		);
		expect(choices.map((c) => c.value)).toEqual([0, 2]);
		expect(choices[0].hint).toBe(
			'editor on port 5678, same as a, b: they cannot run at the same time',
		);
		expect(choices[1].label).toBe('Own ports (slot 2)');
	});

	it('should offer only the default ports when no other slot is free', () => {
		const used = new Map(Array.from({ length: MAX_SLOT }, (_, i) => [i + 1, [`e${i + 1}`]]));
		expect(slotChoices(used).map((c) => c.value)).toEqual([0]);
	});

	it('should ask for the ports when no environment exists, and select own ports', async () => {
		const input = await wizard('new');

		expect(portsPrompt()).toEqual(['Ports', slotChoices(new Map()), 1]);
		expect(input).toMatchObject({ name: 'new', slot: 1, services: 'shared' });
	});

	it('should select the first free slot above the slots of other environments', async () => {
		saveEnv('a', 0);
		saveEnv('b', 1);

		const input = await wizard('new');

		expect(portsPrompt()?.[1].map((choice) => choice.value)).toEqual([0, 2]);
		expect(input?.slot).toBe(2);
	});
});

describe('wizard owner', () => {
	it('should ask once for the owner and set it up by default', async () => {
		const input = await wizard('new');

		const prompts = vi.mocked(select).mock.calls.filter(([message]) => message === 'Owner account');
		expect(prompts).toHaveLength(1);
		expect(prompts[0][2]).toBe(true);
		expect(input?.owner).toBe(true);
	});

	it('should turn the owner setup off when the user declines', async () => {
		vi.mocked(select).mockImplementation(
			async (message: string, choices: Array<Choice<unknown>>, initialValue?: unknown) =>
				message === 'Owner account' ? false : (initialValue ?? choices[0].value),
		);

		try {
			expect((await wizard('new'))?.owner).toBe(false);
		} finally {
			vi.mocked(select).mockReset();
		}
	});
});

describe('wizard name', () => {
	it('should ask again for the name of the shared services', async () => {
		await wizard();

		const validate = vi.mocked(ask).mock.calls[0][1]?.validate;
		expect(validate?.('shared')).toBe('The shared services use this name. Choose another name.');
		expect(validate?.('web')).toBeUndefined();
	});
});

describe('wizard services', () => {
	it('should ask about Postgres and Redis for a Postgres topology and save dedicated', async () => {
		vi.mocked(select)
			.mockResolvedValueOnce('postgres')
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce('dedicated');

		const input = await wizard('new');

		const prompt = vi
			.mocked(select)
			.mock.calls.find(([message]) => message === 'Postgres and Redis');
		expect(prompt?.[1].map((choice) => choice.value)).toEqual(['shared', 'dedicated']);
		expect(input).toMatchObject({ db: 'postgres', services: 'dedicated' });
	});

	it('should not ask about Postgres and Redis for a SQLite topology', async () => {
		await wizard('new');

		expect(vi.mocked(select).mock.calls.map(([message]) => message)).not.toContain(
			'Postgres and Redis',
		);
	});
});

describe('wizard webhook processes', () => {
	afterEach(() => {
		vi.mocked(select).mockReset();
	});

	function answer(answers: Record<string, unknown>) {
		vi.mocked(select).mockImplementation(
			async (message: string, choices: Array<Choice<unknown>>, initialValue?: unknown) =>
				(message in answers ? answers[message] : (initialValue ?? choices[0].value)) as never,
		);
	}

	function prompts() {
		return vi.mocked(select).mock.calls.map(([message]) => message);
	}

	it('should ask for them in queue mode and skip engine v2 when there are some', async () => {
		answer({
			Topology: 'custom',
			Database: 'postgres',
			'Execution mode': true,
			'Webhook processes': 2,
		});

		const input = await wizard('new');

		expect(prompts()).toContain('Webhook processes');
		expect(prompts()).not.toContain('Engine v2');
		expect(input).toMatchObject({ queue: true, webhooks: 2 });
		expect(input?.engine).toBeUndefined();
	});

	it('should not ask for them in regular mode', async () => {
		answer({ Topology: 'custom', Database: 'postgres' });

		await wizard('new');

		expect(prompts()).not.toContain('Webhook processes');
	});
});
