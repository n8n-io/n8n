type TimeZoneGroup = { group: string[] };

export function buildTimezoneData(rawTimeZones: readonly TimeZoneGroup[]): Record<string, string>;
