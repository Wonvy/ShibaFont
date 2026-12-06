import { REPO_NAME, REPO_OWNER } from "./updater";

/** Where user feedback goes. Shown in the app, so every user sees it. */
export const FEEDBACK_EMAIL = "iamwonvy@sohu.com";

/** Mail clients reliably accept mailto URLs up to roughly this length. */
const MAILTO_MAX_LENGTH = 1800;
/** GitHub's new-issue page takes prefilled URLs well beyond this. */
const GITHUB_ISSUE_MAX_LENGTH = 6000;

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
  /** Optional diagnostic log lines appended at the end. */
  logBlock?: string;
  /** Added when the message had to be shortened to fit the mailto URL. */
  truncatedNote: string;
}

function buildBody(message: string, infoLines?: string[], logBlock?: string): string {
  const info = infoLines && infoLines.length > 0 ? `\n\n---\n${infoLines.join("\n")}` : "";
  const logs = logBlock && logBlock.trim() ? `\n\n\`\`\`text\n${logBlock.trim()}\n\`\`\`` : "";
  return `${message}${info}${logs}`;
}

/** The full text, for copying into a web mail when no mail program opens. */
export function feedbackPlainText(draft: FeedbackDraft): string {
  return buildBody(draft.message.trim(), draft.infoLines, draft.logBlock);
}

/**
 * A mailto URL for the draft. Line breaks are CRLF as RFC 6068 asks; a message too
 * long for a mailto URL is shortened (and says so) so the link still opens.
 */
export function buildFeedbackMailto(draft: FeedbackDraft): { url: string; truncated: boolean } {
  const enc = (s: string) => encodeURIComponent(s.replace(/\r?\n/g, "\r\n"));
  return fitMessage(
    draft,
    MAILTO_MAX_LENGTH,
    (message, logBlock) =>
      `mailto:${FEEDBACK_EMAIL}?subject=${enc(draft.subject)}&body=${enc(
        buildBody(message, draft.infoLines, logBlock)
      )}`
  );
}

/**
 * A prefilled "new issue" page on the project's GitHub. The title is the message's
 * first line (or the mail subject); the body is the same text as the email.
 */
export function buildGithubIssueUrl(draft: FeedbackDraft): { url: string; truncated: boolean } {
  const firstLine = draft.message.trim().split(/\r?\n/)[0]?.trim() || "";
  const titleChars = Array.from(firstLine);
  const title = !firstLine
    ? draft.subject
    : titleChars.length > 80
      ? `${titleChars.slice(0, 80).join("")}…`
      : firstLine;
  const base = `https://github.com/${REPO_OWNER}/${REPO_NAME}/issues/new`;
  return fitMessage(
    draft,
    GITHUB_ISSUE_MAX_LENGTH,
    (message, logBlock) =>
      `${base}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(
        buildBody(message, draft.infoLines, logBlock)
      )}`
  );
}

/** Build the URL, trimming logs first and then shortening the message if needed to fit `max`. */
function fitMessage(
  draft: FeedbackDraft,
  max: number,
  make: (message: string, logBlock?: string) => string
): { url: string; truncated: boolean } {
  const message = draft.message.trim();
  const full = make(message, draft.logBlock);
  if (full.length <= max) return { url: full, truncated: false };

  // First try keeping the full user message and trimming the log block from the front (keep most recent lines).
  if (draft.logBlock && draft.logBlock.trim()) {
    const lines = draft.logBlock.trim().split(/\r?\n/);
    for (let keep = lines.length - 1; keep >= 1; keep--) {
      const partialLogs = `…\n${lines.slice(lines.length - keep).join("\n")}`;
      const candidate = make(message, partialLogs);
      if (candidate.length <= max) {
        return { url: candidate, truncated: true };
      }
    }
    const withoutLogs = make(`${message}\n\n${draft.truncatedNote}`, undefined);
    if (withoutLogs.length <= max) {
      return { url: withoutLogs, truncated: true };
    }
  }

  const chars = Array.from(message);
  const shortened = (n: number) => `${chars.slice(0, n).join("")}…\n${draft.truncatedNote}`;
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (make(shortened(mid), undefined).length <= max) lo = mid;
    else hi = mid - 1;
  }
  return { url: make(shortened(lo), undefined), truncated: true };
}
