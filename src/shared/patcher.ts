export interface PatchResult {
  content: string;
  startLine: number; // 1-based inclusive
  endLine: number; // 1-based inclusive
  addedLines: number;
}

/**
 * Applies a targeted append or section patch without blindly overwriting the entire note.
 * Returns updated content and the exact 1-based line range to briefly highlight in the editor.
 */
export function applySafeNotepadEdit(
  existingContent: string,
  mode: 'append' | 'patch',
  textToInsert: string,
  targetSection?: string,
): PatchResult {
  const cleanInsert = textToInsert.replace(/\r\n/g, '\n').trim();
  const base = existingContent.replace(/\r\n/g, '\n');

  if (!cleanInsert) {
    const count = base ? base.split('\n').length : 1;
    return { content: base, startLine: count, endLine: count, addedLines: 0 };
  }

  const insertLines = cleanInsert.split('\n');

  if (mode === 'patch' && targetSection && targetSection.trim()) {
    const lines = base.split('\n');
    const needle = targetSection.trim().toLowerCase();
    const headerIndex = lines.findIndex((line) => line.toLowerCase().includes(needle));

    if (headerIndex !== -1) {
      // Find the end of the matched markdown section (next heading of same or higher level, or EOF).
      let insertAt = lines.length;
      const matchedLine = lines[headerIndex];
      const headingMatch = matchedLine.match(/^(#+)\s+/);
      const level = headingMatch ? headingMatch[1].length : null;

      for (let i = headerIndex + 1; i < lines.length; i++) {
        const candidate = lines[i];
        const nextHeading = candidate.match(/^(#+)\s+/);
        if (nextHeading && (level === null || nextHeading[1].length <= level)) {
          insertAt = i;
          break;
        }
      }

      // Trim trailing blank lines right before the next heading so patch sits snugly inside section.
      while (insertAt > headerIndex + 1 && lines[insertAt - 1].trim() === '') {
        insertAt--;
      }

      const before = lines.slice(0, insertAt);
      const after = lines.slice(insertAt);
      const nextLines = [...before, ...insertLines, ...(after.length && after[0].trim() !== '' ? [''] : []), ...after];
      const startLine = before.length + 1;
      const endLine = startLine + insertLines.length - 1;

      return {
        content: nextLines.join('\n'),
        startLine,
        endLine,
        addedLines: insertLines.length,
      };
    }
  }

  // Default: safe append at end of note
  const trimmedBase = base.trimEnd();
  if (!trimmedBase) {
    return {
      content: cleanInsert,
      startLine: 1,
      endLine: insertLines.length,
      addedLines: insertLines.length,
    };
  }

  const baseLineCount = trimmedBase.split('\n').length;
  const separator = '\n';
  const nextContent = `${trimmedBase}${separator}${cleanInsert}`;
  return {
    content: nextContent,
    startLine: baseLineCount + 1,
    endLine: baseLineCount + insertLines.length,
    addedLines: insertLines.length,
  };
}

/**
 * Normalizes a browser URL bar entry into a safe https URL or search URL.
 * Rejects javascript:, data:, file:, and vbscript: schemes.
 */
export function normalizeBrowserInput(rawInput: string): { url: string; valid: boolean; error?: string } {
  const input = rawInput.trim();
  if (!input) {
    return { url: '', valid: false, error: 'Enter a URL or search query.' };
  }

  const lower = input.toLowerCase();
  if (/^(javascript|data|vbscript|file):/.test(lower)) {
    return { url: '', valid: false, error: 'Blocked unsafe URL scheme.' };
  }

  // Explicit http(s)
  if (/^https?:\/\//i.test(input)) {
    try {
      const parsed = new URL(input);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { url: '', valid: false, error: 'Only http and https URLs are allowed.' };
      }
      return { url: parsed.toString(), valid: true };
    } catch {
      return { url: '', valid: false, error: 'Invalid URL format.' };
    }
  }

  // Bare domain (e.g. ifixit.com, repair.wiki/iphone)
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(input) && !input.includes(' ')) {
    return { url: `https://${input}`, valid: true };
  }

  // Fallback to DuckDuckGo HTML search (friendly & embed-tolerant fallback)
  return {
    url: `https://duckduckgo.com/?q=${encodeURIComponent(input)}`,
    valid: true,
  };
}

export function slugifyNoteName(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/^note:/i, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}
