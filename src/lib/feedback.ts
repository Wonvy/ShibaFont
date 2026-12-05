/** Where user feedback goes. Shown in the app, so every user sees it. */
export const FEEDBACK_EMAIL = "iamwonvy@sohu.com";

/** Mail clients reliably accept mailto URLs up to roughly this length. */
const MAILTO_MAX_LENGTH = 1800;

/** "Windows" / "macOS" / "Linux", plus the reported version where there is one. */
export function describeSystem(): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const win = ua.match(/Windows NT ([\d.]+)/);
  if (win) return `Windows (NT ${win[1]})`;
  const mac = ua.match(/Mac OS X ([\d_]+)/);
  if (mac) return `macOS ${mac[1].replace(/_/g, ".")}`;
  if (/Mac/i.test(ua)) return "macOS";
  if (/Linux/i.test(ua)) return "Linux";
  return ua ? ua.slice(0, 60) : "unknown";
}

export interface FeedbackDraft {
  subject: string;
  message: string;
  /** Appended under a separator when set (version / system lines). */
  infoLines?: string[];
  /** Added when the message had to be shortened to fit the mailto URL. */
  truncatedNote: string;
}

function buildBody(message: string, infoLines?: string[]): string {
  const info = infoLines && infoLines.length > 0 ? `\n\n---\n${infoLines.join("\n")}` : "";
  return `${message}${info}`;
}

/** The full text, for copying into a web mail when no mail program opens. */
export function feedbackPlainText(draft: FeedbackDraft): string {
  return buildBody(draft.message.trim(), draft.infoLines);
}

/**
 * A mailto URL for the draft. Line breaks are CRLF as RFC 6068 asks; a message too
 * long for a mailto URL is shortened (and says so) so the link still opens.
 */
export function buildFeedbackMailto(draft: FeedbackDraft): { url: string; truncated: boolean } {
  const enc = (s: string) => encodeURIComponent(s.replace(/\r?\n/g, "\r\n"));
  const make = (message: string) =>
    `mailto:${FEEDBACK_EMAIL}?subject=${enc(draft.subject)}&body=${enc(
      buildBody(message, draft.infoLines)
    )}`;

  const message = draft.message.trim();
  let url = make(message);
  if (url.length <= MAILTO_MAX_LENGTH) return { url, truncated: false };

  const chars = Array.from(message);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (make(`${chars.slice(0, mid).join("")}…\n${draft.truncatedNote}`).length <= MAILTO_MAX_LENGTH) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  url = make(`${chars.slice(0, lo).join("")}…\n${draft.truncatedNote}`);
  return { url, truncated: true };
}
