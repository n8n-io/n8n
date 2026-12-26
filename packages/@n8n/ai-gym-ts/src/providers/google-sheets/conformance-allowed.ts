import type { AllowedDifference } from '../../conformance/conformance';

/** Known differences from the golden file of the reference Gym, each with its reason. */
export const GOOGLE_SHEETS_ALLOWED: AllowedDifference[] = [
	{
		calls: ['google delete an unknown sheet', 'google-sheets delete an unknown sheet'],
		path: /^body\.error\.(message|errors\[0\]\.message)$/,
		reason:
			'The reference Gym puts the first 14 characters of its own JSON error into the message (`{"error":{"co`), a bug. This Gym gives a readable message. Status, code and reason match.',
	},
];
