import { expr, input, insertRow, trigger, updateRows, workflow } from '../shared/workflow-nodes';

/** The tasks that every new hire gets, one for each step. */
const STARTER_TASKS = [
	{ team: 'IT', title: 'Set up the laptop and accounts' },
	{ team: 'IT', title: 'Grant access to the team tools' },
	{ team: 'HR', title: 'Send the welcome pack and contract' },
	{ team: 'Facilities', title: 'Prepare the desk and badge' },
	{ team: 'Manager', title: 'Plan the first week' },
];

// One insert node for each task keeps the workflow free of code nodes.
const startOnboarding = workflow('Onboarding: Start onboarding', [
	trigger([
		{ name: 'employee', type: 'string' },
		{ name: 'role', type: 'string' },
		{ name: 'manager', type: 'string' },
		{ name: 'startDate', type: 'string' },
	]),
	insertRow('Insert onboarding', 'onboardings', {
		employee: expr(input('employee')),
		role: expr(input('role')),
		manager: expr(input('manager')),
		startDate: expr(input('startDate')),
	}),
	...STARTER_TASKS.map(({ team, title }, index) =>
		insertRow(`Add task ${index + 1}`, 'onboardingTasks', {
			onboardingId: expr("$('Insert onboarding').first().json.id"),
			team,
			title,
			done: false,
		}),
	),
]);

const setTaskDone = workflow('Onboarding: Set task done', [
	trigger([
		{ name: 'taskId', type: 'number' },
		{ name: 'done', type: 'boolean' },
	]),
	updateRows('Update task', 'onboardingTasks', [{ column: 'id', value: expr(input('taskId')) }], {
		done: expr(input('done')),
	}),
]);

export const employeeOnboardingWorkflows = { startOnboarding, setTaskDone };
