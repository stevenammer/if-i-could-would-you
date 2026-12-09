// Small files for the CONTRACT v5 import tests, made in code so nothing binary is checked in.
import { zipSync, strToU8 } from 'fflate';

// A one-page PDF with Helvetica text, one line per entry.
export function makePdf(lines) {
  const content = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj T*`).join(' ')} ET`;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}

// A minimal .docx: one paragraph per line, plus a macro-looking part that must never be read.
export function docx(lines) {
  const body = lines.map((l) => `<w:p><w:r><w:t xml:space="preserve">${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</w:t></w:r></w:p>`).join('');
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    'word/vbaProject.bin': strToU8('MACRO SHOULD NEVER RUN OR BE READ'),
  });
}

export function chatgptExport() {
  const conv = (id, title, user, bot) => ({
    id, title, current_node: 'n3', mapping: {
      n1: { id: 'n1', parent: null, children: ['n2'], message: null },
      n2: { id: 'n2', parent: 'n1', children: ['n3'], message: { author: { role: 'user' }, content: { content_type: 'text', parts: [user] } } },
      n3: { id: 'n3', parent: 'n2', children: [], message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: [bot] } } },
    },
  });
  return [conv('conv-1', 'Gift for Maya', 'problem: cards arrive late', 'Try a web card.'), conv('conv-2', 'Other idea', 'something else', 'Sure.')];
}

export function claudeExport() {
  return [{ uuid: 'u-1', name: 'Card plan', chat_messages: [{ sender: 'human', text: 'problem: the card is always late' }, { sender: 'assistant', content: [{ type: 'text', text: 'A web card fixes that.' }] }] }];
}
