export const FORMAT_VERSION = '1';
/**
 * Packages that carry content which format-1 readers would silently drop use format 2:
 * Preferences, explicitly selected Skills, or both. Format-1 readers reject format 2.
 */
export const EXTENDED_FORMAT_VERSION = '2';

/** Snapshot-aware contract. Production readers and writers must opt in together. */
export const SKILL_SNAPSHOT_FORMAT_VERSION = '3';

export const MANIFEST_FILE = 'manifest.json';
