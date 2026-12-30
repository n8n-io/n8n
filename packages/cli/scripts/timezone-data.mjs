/**
 * Builds the timezone list that `/options/timezones` serves: identifier -> label.
 * This function has no side effects, so that tests can use it without a build.
 */
export function buildTimezoneData(rawTimeZones) {
	const timezones = ['Etc/UTC', 'Etc/GMT', ...rawTimeZones.flatMap((tz) => tz.group)];
	return timezones.sort().reduce((acc, name) => {
		acc[name] = name.replaceAll('_', ' ');
		return acc;
	}, {});
}
