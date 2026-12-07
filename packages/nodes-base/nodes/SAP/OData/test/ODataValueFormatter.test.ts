import type { INode } from 'n8n-workflow';
import { formatODataValue } from '../helpers/ODataValueFormatter';

const node: INode = {
	id: 'formatter',
	name: 'SAP OData',
	type: 'n8n-nodes-base.sapOData',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

// V2 Edm.Time is a duration in a URL literal: time'PT09H15M00S'. The same
// form the key validation and the request bodies use.
describe('Edm.Time literal of a V2 function import parameter', () => {
	it.each([
		['09:15:00', "time'PT09H15M00S'"],
		['PT09H15M00S', "time'PT09H15M00S'"],
		['2026-12-31T09:15:00Z', "time'PT09H15M00S'"],
		['2026-12-31T09:15:00.123+01:00', "time'PT09H15M00S'"],
	])('writes %s as %s', (value, literal) => {
		expect(formatODataValue(value, 'Edm.Time', {}, node)).toBe(literal);
	});

	it('keeps a value that is no time of day as given', () => {
		expect(formatODataValue('25:00:00', 'Edm.Time', {}, node)).toBe("time'25:00:00'");
	});

	it('leaves Edm.TimeOfDay as it was', () => {
		expect(formatODataValue('09:15:00', 'Edm.TimeOfDay', {}, node)).toBe("time'09:15:00'");
	});
});

// V2 Edm.DateTime has no timezone. A value with an offset converts to UTC,
// as in a request body, so the URL and a Create body carry the same time.
describe('Edm.DateTime literal of a V2 function import parameter', () => {
	it.each([
		['2024-01-15T10:30:00+01:00', "datetime'2024-01-15T09:30:00'"],
		['2024-01-15T00:30:00+01:00', "datetime'2024-01-14T23:30:00'"],
		['2024-01-15T10:30:00.123-05:00', "datetime'2024-01-15T15:30:00'"],
	])('converts %s to UTC: %s', (value, literal) => {
		expect(formatODataValue(value, 'Edm.DateTime', {}, node)).toBe(literal);
	});

	it.each([
		['2024-01-15T10:30:00Z', "datetime'2024-01-15T10:30:00'"],
		['2024-01-15T10:30:00.123Z', "datetime'2024-01-15T10:30:00'"],
		['2024-01-15T10:30:00', "datetime'2024-01-15T10:30:00'"],
	])('leaves %s without an offset as it was: %s', (value, literal) => {
		expect(formatODataValue(value, 'Edm.DateTime', {}, node)).toBe(literal);
	});
});
