import { readFileSync } from 'node:fs';

// Some Windows tools save a byte order mark at the start of a text file.
const BYTE_ORDER_MARK = /^﻿/;

/** Reads a JSON file. Throws an error that starts with `Cannot read <path>:` when it fails. */
export function readJsonFile(path) {
	try {
		return JSON.parse(readFileSync(path, 'utf8').replace(BYTE_ORDER_MARK, ''));
	} catch (error) {
		throw new Error(`Cannot read ${path}: ${error.message}`);
	}
}
