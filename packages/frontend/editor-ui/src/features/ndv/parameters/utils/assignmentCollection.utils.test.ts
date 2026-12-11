import { inputDataToAssignments } from './assignmentCollection.utils';

describe('inputDataToAssignments', () => {
	it('uses bracket access for keys that are not valid identifiers', () => {
		const assignments = inputDataToAssignments({ 'first name': 'Ann', 'user-id': 7, name: 'Bob' });
		const values = assignments.map((assignment) => assignment.value);

		expect(values).toContain("={{ $json['first name'] }}");
		expect(values).toContain("={{ $json['user-id'] }}");
		expect(values).toContain('={{ $json.name }}');
	});
});
