export const NOT_RESUME =
  'This document does not appear to be a resume. Please upload a valid resume containing your education, skills, projects or work experience.';
export const UNREADABLE =
  'Unable to read this document. Use an unlocked, readable PDF (up to 12 pages on Android), DOCX or TXT file.';
export function assertDocument(bytes: Uint8Array, name: string) {
  if (!bytes.length || bytes.byteLength > 5242880) throw Error(UNREADABLE);
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'pdf') {
    const tail = String.fromCharCode(...bytes.subarray(Math.max(0, bytes.length - 8192)));
    if (!head.startsWith('%PDF-') || !tail.includes('%%EOF') || /\/Encrypt\b/.test(tail))
      throw Error(UNREADABLE);
  } else if (ext === 'docx') {
    if (!head.startsWith('PK\x03\x04')) throw Error(UNREADABLE);
  } else if (ext !== 'txt' || bytes.includes(0) || head.startsWith('%PDF-') || head.startsWith('PK\x03\x04'))
    throw Error(UNREADABLE);
}
export function assertResume(text: string) {
  const t = text.normalize('NFKC').replace(/\r/g, '\n').trim().slice(0, 100000);
  if (!t || t.includes('\0') || t.replace(/\s/g, '').length < 15) throw Error(UNREADABLE);
  const first = t.slice(0, 1400);
  const other =
    /\b(invoice (?:no|number|date)|tax invoice|bill to|amount due|balance due|payment receipt|marks?\s*sheet|statement of marks|grade (?:sheet|card)|academic transcript|semester results?|hall ticket|maximum marks|marks obtained|certificate of (?:completion|participation|achievement)|this is to certify|isbn|table of contents|all rights reserved|question paper|admit card|purchase order|bank statement|offer letter)\b/i;
  if (other.test(first)) throw Error(NOT_RESUME);
  const contact =
    /[^\s@]+@[^\s@]+\.[a-z]{2,}|(?:github|linkedin)\.com\/|\b(?:phone|mobile|tel)\s*[:+]|(?:\+?\d[ ()-]*){10,13}/i.test(
      first,
    );
  const heading =
    /(?:^|\n)\s*(?:resume|curriculum vitae|professional summary|career objective|profile summary|about me|cv)\b/i.test(
      first,
    );
  const education =
    /\b(?:education|academic background|qualifications|b\.?\s?tech|bsc|bca|mca|bachelor|masters?|degree|diploma|university)\b/i.test(
      t,
    );
  const skills =
    /\b(?:skills?|tech stack|technologies|technical competencies|tools and frameworks|programming languages)\b/i.test(
      t,
    );
  const projects = /\b(?:projects?|portfolio|capstone|developed|built|implemented)\b/i.test(t);
  const work =
    /\b(?:work experience|experience|employment history|internships?|professional history|work history)\b/i.test(
      t,
    );
  const count = [education, skills, projects, work].filter(Boolean).length;
  if (t.length < 60 || count < 2 || (!contact && !heading && count < 3) || !/[a-z]{3,}/i.test(t))
    throw Error(NOT_RESUME);
}
