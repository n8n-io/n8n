import { RecurringCronUnit, RecurringCronUnitList } from '@n8n/constants';
import { DateTime } from 'luxon';
import type { CronExpression } from 'n8n-workflow';

import { InvalidScheduleError } from '../../errors';
import type { RecurringCronSchedule, StoredSchedule } from '../../types';
import { required } from '../field';
import { periodsBetween } from '../periods';
import { type CronCursor, cronNextRun, parseCron, resolvedTimezone, validateCron } from './cron';

/**
 * How many cron fires an "every N periods" scan may reject before giving up.
 * Real schedules stay far below this (a weekly cron kept every N weeks rejects
 * at most 7×N candidates); hitting the bound means the cron fires so much more
 * often than the rule keeps that the schedule is judged malformed.
 */
const MAX_RECURRENCE_CANDIDATES = 10_000;

/**
 * Checks an "every N periods" cron schedule: a valid cron expression, a known
 * period unit, and N of at least 2 (N = 1 keeps every fire, which is a plain
 * cron).
 * @param schedule The recurring_cron schedule to check.
 * @throws {InvalidScheduleError} When the cron, unit, or N is invalid.
 */
export function validateRecurringCron(schedule: RecurringCronSchedule): void {
	validateCron(schedule);

	if (!RecurringCronUnitList.includes(schedule.recurrenceUnit)) {
		throw new InvalidScheduleError(
			`recurring_cron.recurrenceUnit must be one of ${RecurringCronUnitList.join(', ')}, got ${JSON.stringify(schedule.recurrenceUnit)}`,
		);
	}

	if (!Number.isInteger(schedule.recurrenceSize) || schedule.recurrenceSize < 2) {
		throw new InvalidScheduleError(
			`recurring_cron.recurrenceSize must be an integer of at least 2 (a stride of 1 is a plain cron), got ${JSON.stringify(schedule.recurrenceSize)}`,
		);
	}
}

/**
 * Whether the cron expression fires at `wall`, a local wall-clock reading
 * evaluated as if it were UTC. Used to tell a fire shifted out of a skipped
 * spring-forward hour (the expression names the skipped hour) from an ordinary
 * fire that merely sits at the transition instant (an odd-hour schedule's
 * 03:00).
 */
function cronFiresAtWallTime(schedule: RecurringCronSchedule, wall: DateTime): boolean {
	const probe = wall.toMillis();
	try {
		const next = parseCron(schedule.cronExpression, new Date(probe - 1), 'UTC').next().toDate().getTime();
		return next === probe;
	} catch {
		return false;
	}
}

/**
 * Hours between two fires on the local wall clock. A spring-forward transition
 * skips one local hour, and cron shifts a fire that named the skipped hour to
 * the first hour that exists (02:00 becomes 03:00, 02:30 becomes 03:30). That
 * fire stands for the skipped slot, so it is counted from the skipped time: an
 * every-2-hours schedule keeps its 04:00 or 04:30 run. A fire that names an
 * existing time (an odd-hour schedule's 03:00) is counted as itself.
 */
function hoursBetweenFires(
	previousFire: Date,
	candidate: Date,
	schedule: RecurringCronSchedule,
	timezone: string,
): number {
	const start = DateTime.fromJSDate(previousFire, { zone: timezone });
	const end = DateTime.fromJSDate(candidate, { zone: timezone });
	const days = Math.round(end.startOf('day').diff(start.startOf('day'), 'days').days);
	const startMinutes = start.hour * 60 + start.minute;
	// A fire counts from the start of its local hour unless it was shifted out
	// of a skipped slot, in which case it stands for that slot's exact time.
	let fromMinutes = start.hour * 60;
	let shifted = false;
	// On spring-forward day the offset jumps between the previous midnight and
	// this one; compare against the day's earliest offset so the gap stays
	// visible through the whole post-transition hour, not just its first minute.
	const dayStartOffset = Math.min(
		start.startOf('day').offset,
		start.minus({ days: 1 }).startOf('day').offset,
	);
	const gapMinutes = start.offset - dayStartOffset;
	if (gapMinutes > 0) {
		const nominalMinutes = startMinutes - gapMinutes;
		if (nominalMinutes >= 0) {
			const nominalHour = Math.floor(nominalMinutes / 60);
			const nominalMinute = nominalMinutes % 60;
			const wall = DateTime.utc(
				start.year,
				start.month,
				start.day,
				nominalHour,
				nominalMinute,
				start.second,
				start.millisecond,
			);
			if (cronFiresAtWallTime(schedule, wall)) {
				fromMinutes = nominalMinutes;
				shifted = true;
			}
		}
	}
	// Fires inside the same local hour share one period (e.g. :00 and :30 of
	// 03:00 on an odd-hour schedule), unless the previous fire was shifted out
	// of a skipped hour and therefore stands for that earlier slot.
	if (days === 0 && end.hour === start.hour && !shifted) {
		return 0;
	}
	const endMinutes = shifted ? end.hour * 60 + end.minute : end.hour * 60;
	return days * 24 + (endMinutes - fromMinutes) / 60;
}

export function isOnCadence(
	previousFire: Date,
	candidate: Date,
	schedule: RecurringCronSchedule,
	timezone: string,
): boolean {
	const elapsed =
		schedule.recurrenceUnit === RecurringCronUnit.Hours
			? hoursBetweenFires(previousFire, candidate, schedule, timezone)
			: periodsBetween(previousFire, candidate, schedule.recurrenceUnit, timezone);
	return elapsed === 0 || elapsed >= schedule.recurrenceSize;
}

/**
 * The next cron fire the "every N periods" rule keeps, scanning `cursor` forward.
 * @param cursor The cron cursor, advanced past each candidate it rejects.
 * @param schedule The cron expression plus its "every N periods" rule.
 * @param previousFire The fire the rule counts periods from; candidates too
 * close to it are skipped.
 * @param timezone IANA zone the period count runs in.
 * @returns The next kept fire.
 * @throws {InvalidScheduleError} When no fire lands on the cadence within the
 * scan cap (a pathological schedule), instead of looping unbounded.
 */
function advanceToOnCadence(
	cursor: CronCursor,
	schedule: RecurringCronSchedule,
	previousFire: Date,
	timezone: string,
): Date {
	for (let scanned = 0; scanned < MAX_RECURRENCE_CANDIDATES; scanned++) {
		const candidate = cursor.next().toDate();
		if (isOnCadence(previousFire, candidate, schedule, timezone)) {
			return candidate;
		}
	}

	throw new InvalidScheduleError(
		`No fire of cron expression ${JSON.stringify(schedule.cronExpression)} lands on the every-${schedule.recurrenceSize}-${schedule.recurrenceUnit} cadence within ${MAX_RECURRENCE_CANDIDATES} candidates`,
	);
}

/**
 * The next fire of an "every N periods" cron schedule, strictly after `after`.
 *
 * The cron expression proposes candidate times; this returns the first one far
 * enough from the previous fire: either within the same period (so a rule like
 * "Monday and Wednesday" still fires both) or at least N periods later.
 *
 * @param schedule The cron expression plus its "every N periods" rule.
 * @param after The previous fire; the period count is measured from here.
 * @returns The next fire time.
 */
export function recurringCronNextRun(schedule: RecurringCronSchedule, after: Date): Date {
	const timezone = resolvedTimezone(schedule);
	const cursor = parseCron(schedule.cronExpression, after, timezone);
	return advanceToOnCadence(cursor, schedule, after, timezone);
}

/**
 * The first fire of a fresh "every N periods" cron schedule after `from`.
 * The "every N" rule is ignored here: there is no previous fire to count from
 * yet, so applying it would delay the first fire by up to N periods.
 * @param schedule The recurring_cron schedule.
 * @param from The instant the job was registered.
 * @returns The first fire time.
 */
export function recurringCronFirstRun(schedule: RecurringCronSchedule, from: Date): Date {
	return cronNextRun(schedule, from);
}

/**
 * Every kept fire of an "every N periods" cron schedule starting at `first`,
 * oldest first.
 * @param first The first fire to yield. Must be a real fire (each step counts
 * periods from the one before it), so seed it via {@link recurringCronNextRun}.
 * @returns An endless generator of fire times.
 */
export function* recurringCronOccurrences(
	schedule: RecurringCronSchedule,
	first: Date,
): Generator<Date> {
	const timezone = resolvedTimezone(schedule);
	const cursor = parseCron(schedule.cronExpression, first, timezone);
	let previous = first;
	yield previous;
	for (;;) {
		previous = advanceToOnCadence(cursor, schedule, previous, timezone);
		yield previous;
	}
}

/**
 * Builds an "every N periods" cron schedule from a job.
 * @param job The job to build from.
 * @param defaultTimezone Instance default used when the job has no timezone.
 * @returns The recurring_cron schedule.
 * @throws {CorruptStorageRowError} When a required field is unset.
 */
export function resolveRecurringCron(
	job: StoredSchedule,
	defaultTimezone: string,
): RecurringCronSchedule {
	return {
		kind: 'recurring_cron',
		cronExpression: required(job, 'cronExpression') as CronExpression,
		timezone: job.timezone ?? defaultTimezone,
		recurrenceUnit: required(job, 'recurrenceUnit'),
		recurrenceSize: required(job, 'recurrenceSize'),
	};
}
