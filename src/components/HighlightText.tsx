import React from "react";

interface HighlightTextProps {
  text: string;
  query?: string;
  /** Optional space-separated pinyin initials from `FontRecord.pinyinInitials` (e.g. "syht shsc"). */
  pinyinInitials?: string;
  markClassName?: string;
}

type Range = [number, number];

const INDEXABLE_CHAR_RE = /[A-Za-z0-9\u3400-\u9FFF\uF900-\uFAFF]/;
const ASCII_TOKEN_RE = /^[a-z0-9]+$/;

function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length <= 1) return ranges;
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Range[] = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = out[out.length - 1];
    const cur = ranges[i];
    if (cur[0] <= prev[1]) {
      if (cur[1] > prev[1]) prev[1] = cur[1];
    } else {
      out.push(cur);
    }
  }
  return out;
}

/**
 * Computes matched codepoint ranges `[start, end)` in `text` for a search `query`.
 * Supports multi-token case-insensitive substring matches, 1-to-1 pinyin initial matches
 * (e.g. "syht" -> "思源黑体"), and ASCII word-initial matches (e.g. "shs" -> "Source Han Sans").
 */
export function computeHighlightRanges(
  text: string,
  query: string | undefined,
  pinyinInitials?: string
): { chars: string[]; ranges: Range[] } {
  const chars = Array.from(text);
  const trimmed = (query || "").trim();
  if (!trimmed || chars.length === 0) {
    return { chars, ranges: [] };
  }

  const tokens = Array.from(
    new Set(
      trimmed
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
    )
  ).sort((a, b) => b.length - a.length);

  if (tokens.length === 0) {
    return { chars, ranges: [] };
  }

  const lowerChars = chars.map((c) => c.toLowerCase());
  const ranges: Range[] = [];
  const unmatchedAsciiTokens: string[] = [];

  for (const token of tokens) {
    const tokChars = Array.from(token);
    const tokLen = tokChars.length;
    let matchedDirect = false;

    for (let i = 0; i <= lowerChars.length - tokLen; i++) {
      let ok = true;
      for (let j = 0; j < tokLen; j++) {
        if (lowerChars[i + j] !== tokChars[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        ranges.push([i, i + tokLen]);
        matchedDirect = true;
      }
    }

    if (!matchedDirect && ASCII_TOKEN_RE.test(token)) {
      unmatchedAsciiTokens.push(token);
    }
  }

  if (unmatchedAsciiTokens.length > 0) {
    // 1. Pinyin initials alignment (exact 1:1 with Rust `pinyin_index::expand_text_pinyin`).
    const indexablePositions: number[] = [];
    for (let i = 0; i < chars.length; i++) {
      if (INDEXABLE_CHAR_RE.test(chars[i])) {
        indexablePositions.push(i);
      }
    }

    const initVariants = (pinyinInitials || "")
      .toLowerCase()
      .split(/\s+/)
      .filter((v) => v.length > 0 && v.length === indexablePositions.length);

    // 2. ASCII word-start positions (e.g. "Source Han Sans" -> "shs").
    const wordPositions: number[] = [];
    let inWord = false;
    for (let i = 0; i < lowerChars.length; i++) {
      const isAlnum = /^[a-z0-9]$/.test(lowerChars[i]);
      if (isAlnum && !inWord) {
        wordPositions.push(i);
      }
      inWord = isAlnum;
    }
    const wordInitStr = wordPositions.map((idx) => lowerChars[idx]).join("");

    for (const token of unmatchedAsciiTokens) {
      let matched = false;
      for (const variant of initVariants) {
        const pos = variant.indexOf(token);
        if (pos >= 0) {
          for (let k = 0; k < token.length; k++) {
            const charIdx = indexablePositions[pos + k];
            ranges.push([charIdx, charIdx + 1]);
          }
          matched = true;
          break;
        }
      }
      if (!matched && token.length >= 2 && wordInitStr.length >= token.length) {
        const pos = wordInitStr.indexOf(token);
        if (pos >= 0) {
          for (let k = 0; k < token.length; k++) {
            const charIdx = wordPositions[pos + k];
            ranges.push([charIdx, charIdx + 1]);
          }
        }
      }
    }
  }

  return { chars, ranges: mergeRanges(ranges) };
}

/**
 * Renders `text` with characters matching `query` highlighted.
 */
export const HighlightText: React.FC<HighlightTextProps> = ({
  text,
  query,
  pinyinInitials,
  markClassName = "rounded-[3px] bg-primary/20 px-[0.5px] font-semibold text-primary",
}) => {
  if (!query || !query.trim() || !text) {
    return <>{text}</>;
  }

  const { chars, ranges } = computeHighlightRanges(text, query, pinyinInitials);
  if (ranges.length === 0) {
    return <>{text}</>;
  }

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i++) {
    const [start, end] = ranges[i];
    if (start > cursor) {
      nodes.push(chars.slice(cursor, start).join(""));
    }
    nodes.push(
      <mark key={i} className={markClassName}>
        {chars.slice(start, end).join("")}
      </mark>
    );
    cursor = end;
  }
  if (cursor < chars.length) {
    nodes.push(chars.slice(cursor).join(""));
  }
  return <>{nodes}</>;
};
