import { mkdirSync, rmSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_SLOT, parseTopology, saveTopology } from '../src/config/env-yaml';
import { envsDir, globalConfigFile, licensesDir } from '../src/config/paths';
import { writeLicense } from '../src/licenses';
import { envPaths } from '../src/environment';
import { preferredSlot, slotChoices, wizard } from '../src/commands/wizard';
import { ask, type Choice, editSettings, select } from '../src/ui/prompt';

// Each prompt answers with its default, or with its first choice.
vi.mock('../src/ui/prompt', async (importOriginal) => ({
	...(await importOriginal<typeof import('../src/ui/prompt')>()),
	editSettings: vi.fn(),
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
	rmSync(licensesDir(), { recursive: true, force: true });
	rmSync(globalConfigFile(), { force: true });
	rmSync(envsDir(), { recursive: true, force: true });
	vi.clearAllMocks();
});

function saveEnv(name: string, slot: number) {
	const paths = envPaths(name);
	mkdirSync(paths.root, { recursive: true });
	saveTopology(paths.envYaml, parseTopology({ name, slot }));
}

function keys(sequence = '\r') {
	vi.mocked(editSettings).mockImplementation(async (rows) => {
		const { editSettings: edit } =
			await vi.importActual<typeof import('../src/ui/prompt')>('../src/ui/prompt');
		const input = new PassThrough();
		const output = new PassThrough();
		const result = edit(rows, { input, output });
		input.write(sequence);
		await result;
	});
}

beforeEach(() => keys());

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

		expect(input).toMatchObject({ name: 'new', slot: 1, services: 'shared' });
	});

	it('should select the first free slot above the slots of other environments', async () => {
		saveEnv('a', 0);
		saveEnv('b', 1);

		const input = await wizard('new');

		expect(input?.slot).toBe(2);
	});
});

describe('wizard add-ons', () => {
	it('applies all edits from one add-ons step', async () => {
		const cert = {
			kind: 'cert',
			value: Buffer.from('{}').toString('base64'),
			tenantId: '1',
		} as const;
		writeLicense('first', cert);
		writeLicense('second', cert);
		vi.mocked(select).mockResolvedValueOnce('postgres');
		const down = '\x1b[B';
		const right = '\x1b[C';
		const left = '\x1b[D';
		keys([' ', ' ', right, ' ', right, left].join(down) + '\r');
		const input = await wizard('new');
		expect(input).toMatchObject({
			tunnel: { provider: 'cloudflare' },
			mail: { provider: 'mailpit' },
			services: 'dedicated',
			license: 'second',
			owner: false,
			slot: 0,
		});
	});

	it('keeps the defaults and hides service sharing for SQLite', async () => {
		const input = await wizard('new');
		expect(input).toMatchObject({ owner: true, services: 'shared' });
		expect(input?.mail).toBeUndefined();
		expect(input?.tunnel).toBeUndefined();
		expect(vi.mocked(editSettings).mock.calls[0][0].map((row) => row.label)).toEqual([
			'Public HTTPS URL',
			'Email',
			'Owner account',
			'License',
			'Ports',
		]);
	});

	it.each(['work', false] as const)(
		'skips license selection for an explicit override of %s',
		async (license) => {
			const input = await wizard('new', { license });
			expect(input?.license).toBe(license || undefined);
			expect(vi.mocked(editSettings).mock.calls[0][0].map((row) => row.label)).not.toContain(
				'License',
			);
		},
	);
});

describe('wizard name', () => {
	it('should ask again for the name of the shared services', async () => {
		await wizard();

		const validate = vi.mocked(ask).mock.calls[0][1]?.validate;
		expect(validate?.('shared')).toBe('The shared services use this name. Choose another name.');
		expect(validate?.('web')).toBeUndefined();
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
