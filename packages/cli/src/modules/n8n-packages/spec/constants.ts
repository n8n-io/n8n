export const FORMAT_VERSION = '1';
/**
 * Packages that carry content which format-1 readers would silently drop use format 2:
 * Preferences, explicitly selected Skills, or both. Format-1 readers reject format 2.
 */
export const EXTENDED_FORMAT_VERSION = '2';

/** Preserves Skill snapshots and exact Agent pins across instances. */
export const SKILL_SNAPSHOT_FORMAT_VERSION = '3';

export const MANIFEST_FILE = 'manifest.json';

/** The custom field definitions that the packaged resources use. */
export const CUSTOM_FIELDS_FILE = 'custom-fields.json';
