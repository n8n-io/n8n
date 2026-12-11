import { parseArgs, skipReason, withSimSetup } from '../cli/sim-setup';
import type { SimCaseData } from '../sim/case-data';
import type { WorkflowTestCase } from '../types';

const setup: SimCaseData = {
	source: 'abc',
	services: ['slack'],
	unseeded: [],
	worlds: { slack: { entities: [] } },
	ids: [],
	gaps: [],
	scenarios: {},
};

describe('eval:sim-setup', () => {
	it('needs a selector, so a call without one never writes every case', () => {
		expect(() => parseArgs(['--base-url', 'http://localhost:5678'])).toThrow('Name the cases');
	});

	it('reads slugs, a filter and the options', () => {
		const parsed = parseArgs([
			'case-a',
			'--filter',
			'gmail',
			'--rewrite',
			'--check',
			'--concurrency',
			'2',
			'--sim-examples',
			'/examples',
		]);

		expect(parsed).toMatchObject({
			helpRequested: false,
			args: {
				slugs: ['case-a'],
				filter: 'gmail',
				rewrite: true,
				check: true,
				concurrency: 2,
				examplesDir: '/examples',
				baseUrl: 'http://localhost:5678',
			},
		});
	});

	it('refuses a flag it does not know', () => {
		expect(() => parseArgs(['case-a', '--suite', '8'])).toThrow('Unknown flag --suite');
	});

	it('skips a case that builds no workflow from a conversation', () => {
		const base = { complexity: 'medium', tags: [] } as unknown as WorkflowTestCase;

		expect(
			skipReason({ ...base, conversation: [{ role: 'user', text: 'Build it' }] }),
		).toBeUndefined();
		expect(skipReason(base)).toContain('replay');
		expect(skipReason({ ...base, agentRun: {} } as unknown as WorkflowTestCase)).toContain(
			'Agent run',
		);
	});

	it('changes only the simSetup key of a case file, and keeps the tab layout', () => {
		const file = '{\n\t"complexity": "medium",\n\t"simSetup": {\n\t\t"source": "old"\n\t}\n}\n';

		const written = withSimSetup(file, setup);

		expect(JSON.parse(written)).toEqual({ complexity: 'medium', simSetup: setup });
		expect(
			written.startsWith('{\n\t"complexity": "medium",\n\t"simSetup": {\n\t\t"source": "abc"'),
		).toBe(true);
		expect(written.endsWith('}\n')).toBe(true);
	});
});
