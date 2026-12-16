/**
 * The name under which agents find a knowledge file. A PDF is stored as its
 * extracted text, so `report.pdf` becomes `report.txt`. Two files with the same
 * result cannot be in one collection.
 * Undefined for a name that cannot be a file name.
 */
export function getKnowledgeContentFileName(fileName: string): string | undefined {
	// Same result as POSIX `path.basename`: the part after the last `/`.
	const baseName = fileName.replace(/\/+$/, '').split('/').pop() ?? '';
	const sanitized = Array.from(baseName, (character) =>
		character === '\\' || character.charCodeAt(0) < 32 ? '_' : character,
	).join('');
	// `.` and `..` would resolve outside the knowledge files directory.
	if (!sanitized || sanitized === '.' || sanitized === '..') return undefined;

	// Same rule as `path.extname`: a leading dot does not start an extension.
	const dot = sanitized.lastIndexOf('.');
	if (dot > 0 && sanitized.slice(dot).toLowerCase() === '.pdf') {
		return `${sanitized.slice(0, dot)}.txt`;
	}
	return sanitized;
}
