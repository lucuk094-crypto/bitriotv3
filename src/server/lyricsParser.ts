export interface LyricWord {
  text: string;
  begin: number;
  end: number;
}

export interface LyricLine {
  begin: number;
  end: number;
  words: LyricWord[];
  rawText: string;
}

export function parseTimeMs(timeStr: string | null | undefined): number {
  if (!timeStr) return 0;
  if (!timeStr.includes(':')) {
    const num = Number.parseFloat(timeStr);
    return Number.isFinite(num) ? Math.floor(num * 1000) : 0;
  }
  const parts = timeStr.split(':');
  let seconds = 0;
  if (parts.length === 3) {
    seconds =
      Number.parseFloat(parts[0]) * 3600 +
      Number.parseFloat(parts[1]) * 60 +
      Number.parseFloat(parts[2]);
  } else if (parts.length === 2) {
    seconds = Number.parseFloat(parts[0]) * 60 + Number.parseFloat(parts[1]);
  }
  return Number.isFinite(seconds) ? Math.floor(seconds * 1000) : 0;
}

function stripTags(str: string): string {
  return str.replace(/<[^>]+>/g, '').trim();
}

export function parseTtml(xmlString: string): LyricLine[] {
  try {
    const parsedLines: LyricLine[] = [];
    const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let pMatch: RegExpExecArray | null;

    while ((pMatch = pRegex.exec(xmlString)) !== null) {
      const attrs = pMatch[1];
      const inner = pMatch[2];
      const beginMatch = attrs.match(/\bbegin=["']([^"']+)["']/i);
      const endMatch = attrs.match(/\bend=["']([^"']+)["']/i);
      const lineBegin = parseTimeMs(beginMatch?.[1]);
      const lineEnd = parseTimeMs(endMatch?.[1]);

      const words: LyricWord[] = [];
      const spanRegex = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
      let spanMatch: RegExpExecArray | null;

      while ((spanMatch = spanRegex.exec(inner)) !== null) {
        const sAttrs = spanMatch[1];
        const sBegin = sAttrs.match(/\bbegin=["']([^"']+)["']/i)?.[1];
        const sEnd = sAttrs.match(/\bend=["']([^"']+)["']/i)?.[1];
        words.push({
          text: stripTags(spanMatch[2]),
          begin: parseTimeMs(sBegin),
          end: parseTimeMs(sEnd),
        });
      }

      const rawText = stripTags(inner).replace(/\s+/g, ' ').trim();
      if (words.length === 0) {
        const parts = rawText.split(' ').filter(Boolean);
        const totalChars = parts.join('').length || 1;
        let currentBegin = lineBegin;
        for (const part of parts) {
          const duration = ((lineEnd - lineBegin) * part.length) / totalChars;
          words.push({
            text: part,
            begin: Math.floor(currentBegin),
            end: Math.floor(currentBegin + duration),
          });
          currentBegin += duration;
        }
      }

      parsedLines.push({
        begin: lineBegin,
        end: lineEnd,
        words,
        rawText,
      });
    }

    return parsedLines;
  } catch {
    return [];
  }
}

export function parseLrc(lrcString: string): LyricLine[] {
  const lines = lrcString.split('\n');
  const parsedLines: LyricLine[] = [];
  const timeRegex = /\[(\d{2}):(\d{2}\.\d{2,3})\]/;

  for (const line of lines) {
    const match = timeRegex.exec(line);
    if (match) {
      const minutes = Number.parseInt(match[1], 10);
      const seconds = Number.parseFloat(match[2]);
      const beginMs = Math.floor((minutes * 60 + seconds) * 1000);
      const text = line.replace(/\[\d{2}:\d{2}\.\d{2,3}\]/g, '').trim();
      parsedLines.push({
        begin: beginMs,
        end: 0,
        words: [],
        rawText: text,
      });
    }
  }

  for (let i = 0; i < parsedLines.length; i++) {
    const currentLine = parsedLines[i];
    const endMs =
      i < parsedLines.length - 1 ? parsedLines[i + 1].begin : currentLine.begin + 5000;
    currentLine.end = endMs;

    const parts = currentLine.rawText.split(' ').filter(Boolean);
    if (parts.length === 0) {
      currentLine.words = [{ text: '', begin: currentLine.begin, end: currentLine.end }];
    } else {
      const timePerWord = Math.floor((currentLine.end - currentLine.begin) / parts.length);
      let currentWordBegin = currentLine.begin;
      for (const part of parts) {
        currentLine.words.push({
          text: part,
          begin: currentWordBegin,
          end: currentWordBegin + timePerWord,
        });
        currentWordBegin += timePerWord;
      }
    }
  }

  return parsedLines;
}

export async function fetchSyncedLyrics(
  songName: string,
  artistName: string,
  duration?: string,
  forceRefresh = false
): Promise<LyricLine[] | null> {
  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Accept: 'application/json, text/plain, */*',
  };

  const artistQueries = [artistName];
  if (artistName.includes(',')) {
    for (const part of artistName.split(',')) {
      const trimmed = part.trim();
      if (trimmed && !artistQueries.includes(trimmed)) {
        artistQueries.push(trimmed);
      }
    }
  }

  for (const artistQ of artistQueries) {
    if (!forceRefresh) {
      // 1. Boidu TTML
      try {
        const u = new URL('https://lyrics-api.boidu.dev/getLyrics');
        u.searchParams.set('s', songName);
        u.searchParams.set('a', artistQ);
        if (duration) u.searchParams.set('d', duration);
        const res = await fetch(u.toString(), { headers, signal: AbortSignal.timeout(6000) });
        if (res.ok) {
          const data = (await res.json()) as { ttml?: string };
          if (data.ttml) {
            const parsed = parseTtml(data.ttml);
            if (parsed.length > 0) return parsed;
          }
        }
      } catch {
        // ignore and continue
      }

      // 2. Boidu Kugou TTML
      try {
        const u = new URL('https://lyrics-api.boidu.dev/kugou/getLyrics');
        u.searchParams.set('s', songName);
        u.searchParams.set('a', artistQ);
        if (duration) u.searchParams.set('d', duration);
        const res = await fetch(u.toString(), { headers, signal: AbortSignal.timeout(6000) });
        if (res.ok) {
          const data = (await res.json()) as { ttml?: string };
          if (data.ttml) {
            const parsed = parseTtml(data.ttml);
            if (parsed.length > 0) return parsed;
          }
        }
      } catch {
        // ignore and continue
      }
    }

    // 3. LRCLIB
    try {
      const q = `${songName} ${artistQ}`.trim();
      const res = await fetch(
        `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
        { headers, signal: AbortSignal.timeout(6000) }
      );
      if (res.ok) {
        const items = (await res.json()) as Array<{ syncedLyrics?: string }>;
        if (Array.isArray(items)) {
          for (const item of items) {
            if (item.syncedLyrics) {
              const parsed = parseLrc(item.syncedLyrics);
              if (parsed.length > 0) return parsed;
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // 4. Song-name-only LRCLIB fallback
  try {
    const res = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(songName)}`,
      { headers, signal: AbortSignal.timeout(6000) }
    );
    if (res.ok) {
      const items = (await res.json()) as Array<{ syncedLyrics?: string }>;
      if (Array.isArray(items)) {
        for (const item of items) {
          if (item.syncedLyrics) {
            const parsed = parseLrc(item.syncedLyrics);
            if (parsed.length > 0) return parsed;
          }
        }
      }
    }
  } catch {
    // ignore
  }

  return null;
}
