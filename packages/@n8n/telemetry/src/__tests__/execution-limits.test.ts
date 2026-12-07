import { TELEMETRY_EVENT } from '../telemetry-events';
import { getEventValidationError } from '../validate';

const events = TELEMETRY_EVENT.EXECUTION_LIMITS;

const savedPolicy = {
	user_id: 'user-1',
	action: 'created',
	policy_scope: 'shared',
	policy_id: 'policy-1',
	period_unit: 'month',
	max_executions: 1000,
	project_count: 0,
	public_api: false,
};

const assignments = {
	user_id: 'user-1',
	action: 'assigned',
	target: 'projects',
	policy_id: 'policy-1',
	project_count: 2,
	public_api: true,
	public_api_client: 'n8n_cli',
};

describe('execution limit events', () => {
	it('contains the two registered execution limit events', () => {
		expect(Object.keys(events)).toHaveLength(2);
	});

	describe('User saved execution limit policy', () => {
		const event = events.USER_SAVED_EXECUTION_LIMIT_POLICY;

		it('accepts a valid payload', () => {
			expect(getEventValidationError(event, savedPolicy)).toBeNull();
		});

		it('accepts the instance limit with null policy id, maximum and project count', () => {
			expect(
				getEventValidationError(event, {
					...savedPolicy,
					policy_scope: 'instance',
					policy_id: null,
					max_executions: null,
					project_count: null,
				}),
			).toBeNull();
		});

		it.each(['created', 'updated', 'duplicated', 'deleted'])('accepts the action %s', (action) => {
			expect(getEventValidationError(event, { ...savedPolicy, action })).toBeNull();
		});

		it('rejects an unknown action', () => {
			expect(getEventValidationError(event, { ...savedPolicy, action: 'archived' })).not.toBeNull();
		});

		it('rejects an unknown policy scope', () => {
			expect(
				getEventValidationError(event, { ...savedPolicy, policy_scope: 'global' }),
			).not.toBeNull();
		});

		it('rejects an unknown public API client', () => {
			expect(
				getEventValidationError(event, {
					...savedPolicy,
					public_api: true,
					public_api_client: 'cli',
				}),
			).not.toBeNull();
		});

		it('needs the user id', () => {
			const { user_id: _, ...withoutUser } = savedPolicy;
			expect(getEventValidationError(event, withoutUser)).not.toBeNull();
		});
	});

	describe('User updated execution limit policy assignments', () => {
		const event = events.USER_UPDATED_EXECUTION_LIMIT_POLICY_ASSIGNMENTS;

		it('accepts a valid payload', () => {
			expect(getEventValidationError(event, assignments)).toBeNull();
		});

		it.each(['projects', 'newProjects', 'personalProjects'])('accepts the target %s', (target) => {
			expect(getEventValidationError(event, { ...assignments, target })).toBeNull();
		});

		it('accepts a scope that loses its policy with a null project count', () => {
			expect(
				getEventValidationError(event, {
					...assignments,
					action: 'unassigned',
					target: 'newProjects',
					project_count: null,
				}),
			).toBeNull();
		});

		it('rejects a null policy id', () => {
			expect(getEventValidationError(event, { ...assignments, policy_id: null })).not.toBeNull();
		});

		it('rejects an unknown action', () => {
			expect(getEventValidationError(event, { ...assignments, action: 'moved' })).not.toBeNull();
		});

		it('rejects an unknown target', () => {
			expect(getEventValidationError(event, { ...assignments, target: 'instance' })).not.toBeNull();
		});
	});
});
