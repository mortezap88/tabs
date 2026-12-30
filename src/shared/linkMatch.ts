export interface MatchableLink {
  title: string;
  url: string;
  snippet?: string;
}

function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/\u200c/g, ' ')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemBasic(word: string): string {
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1);
  return word;
}

/**
 * Scores how well a visible link/result matches a spoken label like "Films", "IMDb", or "CERN".
 * Returns 0 when there is no meaningful match.
 */
export function scoreLinkMatch(item: MatchableLink, rawQuery: string): number {
  const query = normalizeForMatch(rawQuery);
  if (!query) return 0;

  const title = normalizeForMatch(item.title || '');
  const snippet = normalizeForMatch(item.snippet || '');
  const urlPath = normalizeForMatch(
    (item.url || '').replace(/^https?:\/\/(www\.)?/i, ''),
  );

  if (title === query) return 100;
  if (title.startsWith(`${query} `) || title.startsWith(query)) return 85;
  if (` ${title} `.includes(` ${query} `)) return 75;
  if (title.includes(query)) return 62;

  const qTokens = query.split(' ').filter((t) => t.length > 0);
  if (qTokens.length > 0) {
    const titleTokens = new Set(title.split(' ').map(stemBasic));
    const urlTokens = new Set(urlPath.split(' ').map(stemBasic));
    const snippetTokens = new Set(snippet.split(' ').map(stemBasic));

    let titleHits = 0;
    let urlHits = 0;
    let snippetHits = 0;
    for (const qt of qTokens) {
      const qStem = stemBasic(qt);
      if (titleTokens.has(qStem) || title.includes(qStem)) titleHits++;
      else if (urlTokens.has(qStem) || urlPath.includes(qStem)) urlHits++;
      else if (snippetTokens.has(qStem) || snippet.includes(qStem)) snippetHits++;
    }

    if (titleHits === qTokens.length) return 70;
    if (titleHits + urlHits === qTokens.length) return 55;
    if (titleHits + urlHits + snippetHits === qTokens.length && (titleHits > 0 || urlHits > 0)) return 40;
    if (titleHits > 0) return Math.round(30 * (titleHits / qTokens.length));
  }

  if (urlPath.includes(query)) return 45;
  if (` ${snippet} `.includes(` ${query} `)) return 25;
  return 0;
}

/**
 * Returns the best matching visible link/result (0-based index) or -1 if none match clearly.
 */
export function findBestMatchingLink<T extends MatchableLink>(
  items: T[],
  rawQuery: string,
): { index: number; item: T; score: number } | null {
  let bestIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < items.length; i++) {
    const score = scoreLinkMatch(items[i], rawQuery);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  if (bestIdx === -1 || bestScore < 25) return null;
  return { index: bestIdx, item: items[bestIdx], score: bestScore };
}
