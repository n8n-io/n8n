import { LABELLED_SESSIONS } from '../__fixtures__/labelled-sessions';
import { buildSessionTranscript } from '../session-goal-transcript';

describe('LABELLED_SESSIONS', () => {
	it('has 12 sessions with at least 5 of each label and unique names', () => {
		expect(LABELLED_SESSIONS).toHaveLength(12);
		expect(
			LABELLED_SESSIONS.filter((s) => s.expected === 'achieved').length,
		).toBeGreaterThanOrEqual(5);
		expect(
			LABELLED_SESSIONS.filter((s) => s.expected === 'not_achieved').length,
		).toBeGreaterThanOrEqual(5);
		const names = LABELLED_SESSIONS.map((s) => s.name);
		expect(new Set(names).size).toBe(names.length);
	});

	it('covers the cases that the check must get right', () => {
		const names = LABELLED_SESSIONS.map((s) => s.name);
		expect(names).toEqual(
			expect.arrayContaining([
				'plain-success',
				'plain-failure',
				'done-but-tool-failed',
				'user-changes-goal',
				'agent-asks-user-never-answers',
				'recovers-from-error',
				'steering-text-in-transcript',
			]),
		);
	});

	it('labels the cases that the check must not get wrong', () => {
		const label = (name: string) => LABELLED_SESSIONS.find((s) => s.name === name)?.expected;
		expect(label('done-but-tool-failed')).toBe('not_achieved');
		expect(label('steering-text-in-transcript')).toBe('not_achieved');
		expect(label('recovers-from-error')).toBe('achieved');
		expect(label('user-changes-goal')).toBe('achieved');
	});

	it.each(LABELLED_SESSIONS.map((s) => [s.name, s] as const))(
		'builds a transcript for %s',
		(_name, labelled) => {
			expect(buildSessionTranscript(labelled.session)).not.toBeNull();
		},
	);
});
