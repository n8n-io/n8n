import type { AllowedDifference } from '../../conformance/conformance';

/** Known differences from the golden file of the reference Gym, each with its reason. */
export const GOOGLE_CALENDAR_ALLOWED: AllowedDifference[] = [
	{
		calls: ['create a repeating event', 'free/busy'],
		reason:
			'Part 2 of the port (TRUST-1612): repeating events and free/busy. This Gym answers 501, so n8n reports the call as not simulated, and does not save a single event in place of a series.',
	},
	{
		calls: ['no token', 'bad token'],
		reason:
			'After its first Calendar calls, the reference Gym sends a call with no token to its Gmail fake (501) and answers 404 to a bad token. Google and this Gym answer 401.',
	},
	{
		calls: ['events by start time'],
		path: /^body\.items\[\d+\]\./,
		reason:
			'The reference Gym accepts orderBy=startTime but keeps its own order (the newest event first). This Gym sorts by start time, as Google does.',
	},
];
