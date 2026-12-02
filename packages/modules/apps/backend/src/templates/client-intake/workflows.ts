import { expr, input, insertRow, trigger, updateRows, workflow } from '../shared/workflow-nodes';

const submitIntake = workflow('Client intake: Submit intake', [
	trigger([
		{ name: 'company', type: 'string' },
		{ name: 'contactName', type: 'string' },
		{ name: 'contactEmail', type: 'string' },
		{ name: 'service', type: 'string' },
		{ name: 'notes', type: 'string' },
	]),
	insertRow('Insert client', 'clients', {
		company: expr(input('company')),
		contactName: expr(input('contactName')),
		contactEmail: expr(input('contactEmail')),
		service: expr(input('service')),
		notes: expr(input('notes')),
		status: 'new',
		owner: '',
	}),
]);

const updateClient = workflow('Client intake: Update client', [
	trigger([
		{ name: 'clientId', type: 'number' },
		{ name: 'status', type: 'string' },
		{ name: 'owner', type: 'string' },
	]),
	updateRows('Update client', 'clients', [{ column: 'id', value: expr(input('clientId')) }], {
		status: expr(input('status')),
		owner: expr(input('owner')),
	}),
]);

export const clientIntakeWorkflows = { submitIntake, updateClient };
