import type { AllowedDifference } from '../../conformance/conformance';

/** Known differences from the golden file of the reference Gym, each with its reason. */
export const GOOGLE_CALENDAR_ALLOWED: AllowedDifference[] = [
	{
		calls: ['create a repeating event', 'free/busy'],
		reason:
			'Part 2 of the port (TRUST-1612): repeating events and free/busy. This Gym answers 501, so n8n reports the call as not simulated, and does not save a single event in place of a series.',
	},
	{
		calls: ['events by start time'],
		path: /^body\.items\[\d+\]\./,
		reason:
			'The reference Gym accepts orderBy=startTime but keeps its own order (the newest event first). This Gym sorts by start time, as Google does.',
	},
];
