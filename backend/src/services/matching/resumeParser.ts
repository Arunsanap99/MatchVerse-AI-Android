import mammoth from 'mammoth';

export async function extractTextFromResumeBuffer(
  buffer: Buffer,
  mimeType: string,
  fileName: string
): Promise<string> {
  const lowerMime = (mimeType || '').toLowerCase();
  const lowerName = (fileName || '').toLowerCase();

  if (lowerMime.includes('pdf') || lowerName.endsWith('.pdf')) {
    const mod = (await import('pdf-parse')) as {
      default?: (buf: Buffer) => Promise<{ text?: string }>;
      PDFParse?: new (opts: { data: Buffer }) => { destroy:()=>Promise<void>;getText: () => Promise<{ text?: string }> };
    };
    if (typeof mod.default === 'function') {
      const parsed = await mod.default(buffer);
      return String(parsed.text ?? '').trim();
    }
    if (mod.PDFParse) {
      const parser = new mod.PDFParse({ data: buffer });
      try{return String((await parser.getText()).text??'').trim()}finally{await parser.destroy()}
    }
    throw new Error('pdf-parse API unavailable.');
  }

  if (
    lowerMime.includes('wordprocessingml') ||
    lowerName.endsWith('.docx')
  ) {
    const result = await mammoth.extractRawText({ buffer });
    return String(result.value ?? '').trim();
  }

  return buffer.toString('utf8').trim();
}
