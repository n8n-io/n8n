import { extractDataFromPDF } from '@utils/binary';
import type { IExecuteFunctions } from 'n8n-workflow';
import { BINARY_ENCODING } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

// A one-page PDF whose Japanese font uses the predefined 90ms-RKSJ-H character map
// instead of embedding one, as many real-world CJK documents do.
function createPdfWithPredefinedCMap(): Buffer {
	// "請求書" encoded in Shift-JIS
	const content = 'BT /F1 24 Tf 72 720 Td <90BF8B818F91> Tj ET';
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
		'<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /90ms-RKSJ-H /DescendantFonts [6 0 R] >>',
		`<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
		'<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R >>',
		'<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 6 /FontBBox [0 -141 1000 859] /ItalicAngle 0 /Ascent 859 /Descent -141 /CapHeight 709 /StemV 69 >>',
	];

	let pdf = '%PDF-1.4\n';
	const offsets: number[] = [];
	objects.forEach((body, index) => {
		offsets.push(pdf.length);
		pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xrefOffset = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	pdf += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

	return Buffer.from(pdf, 'latin1');
}

describe('extractDataFromPDF with predefined character maps', () => {
	it('should keep text that relies on a predefined CMap', async () => {
		const helpers = mock<IExecuteFunctions['helpers']>();
		const executeFunctions = mock<IExecuteFunctions>({ helpers });
		helpers.assertBinaryData.mockReturnValue({
			data: createPdfWithPredefinedCMap().toString(BINARY_ENCODING),
			mimeType: 'application/pdf',
		});

		const result = await extractDataFromPDF.call(executeFunctions, 'data');

		expect(result.text).toBe('請求書');
	});
});
