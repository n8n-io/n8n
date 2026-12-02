import type { AppTemplateManifest } from '../app-template.schema';

export const employeeOnboardingManifest: AppTemplateManifest = {
	id: 'employee-onboarding',
	name: 'Employee onboarding',
	description:
		'Start an onboarding for a new hire and track the tasks for IT, HR, facilities, and the manager.',
	category: 'operations',
	defaultNamespace: 'onboarding',
	dataTables: [
		{
			ref: 'onboardings',
			name: 'Onboardings',
			columns: [
				{ name: 'employee', type: 'string' },
				{ name: 'role', type: 'string' },
				{ name: 'manager', type: 'string' },
				{ name: 'startDate', type: 'string' },
			],
		},
		{
			ref: 'onboardingTasks',
			name: 'Onboarding tasks',
			columns: [
				{ name: 'onboardingId', type: 'number' },
				{ name: 'team', type: 'string' },
				{ name: 'title', type: 'string' },
				{ name: 'done', type: 'boolean' },
			],
		},
	],
	workflows: [{ ref: 'startOnboarding' }, { ref: 'setTaskDone' }],
	bindings: [
		// The app reads the tables. Only the workflows change them.
		{ key: 'onboardings', kind: 'dataTable', ref: 'onboardings', permissions: ['read'] },
		{ key: 'tasks', kind: 'dataTable', ref: 'onboardingTasks', permissions: ['read'] },
		{ key: 'startOnboarding', kind: 'workflow', ref: 'startOnboarding' },
		{ key: 'setTaskDone', kind: 'workflow', ref: 'setTaskDone' },
	],
};
