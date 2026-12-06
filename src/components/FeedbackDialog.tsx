import React, { useEffect, useMemo, useState } from "react";
import { ChevronDown, Copy, Github, Mail } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { getAppLogs } from "../lib/tauri";
import type { AppLogEntry } from "../types";
import { getCurrentAppVersion, openExternalUrl } from "../lib/updater";
import {
  buildFeedbackMailto,
  buildGithubIssueUrl,
  describeSystem,
  FEEDBACK_EMAIL,
  feedbackPlainText,
  type FeedbackDraft,
} from "../lib/feedback";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

interface FeedbackDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNotify: (msg: string) => void;
}

/**
 * Status-bar feedback: the user writes a message and sends it with their own mail
 * program (mailto), so replies come back by email, or files it as a GitHub issue. The text is kept while the app
 * runs, so it can still be copied if no mail program opened.
 */
export const FeedbackDialog: React.FC<FeedbackDialogProps> = ({ open, onOpenChange, onNotify }) => {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const [includeInfo, setIncludeInfo] = useState(true);
  const [includeLogs, setIncludeLogs] = useState(true);
  const [previewLogs, setPreviewLogs] = useState(false);
  const [recentLogs, setRecentLogs] = useState<AppLogEntry[]>([]);
  const [version, setVersion] = useState("");
  const system = describeSystem();

  useEffect(() => {
    if (!open || version) return;
    getCurrentAppVersion()
      .then(setVersion)
      .catch(() => {});
  }, [open, version]);

  useEffect(() => {
    if (!open) return;
    getAppLogs(30)
      .then((res) => setRecentLogs(res.entries || []))
      .catch(() => setRecentLogs([]));
  }, [open]);

  const formattedLogBlock = useMemo(() => {
    if (!includeLogs || recentLogs.length === 0) return undefined;
    return recentLogs
      .map((e) => `${e.timestamp} [${e.level}] [${e.scope}] ${e.message}`)
      .join("\n");
  }, [includeLogs, recentLogs]);

  const draft: FeedbackDraft = {
    subject: t("feedback.subject", { version: version ? `v${version}` : "" }).trim(),
    message,
    infoLines: includeInfo
      ? [
          t("feedback.infoVersion", { version: version ? `v${version}` : "-" }),
          t("feedback.infoSystem", { system }),
        ]
      : undefined,
    logBlock: formattedLogBlock,
    truncatedNote: t("feedback.truncatedNote"),
  };
  const empty = !message.trim();

  const copy = async (text: string, notice: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(notice);
    } catch {
      onNotify(t("feedback.copyFailed"));
    }
  };

  const send = async () => {
    const { url, truncated } = buildFeedbackMailto(draft);
    if (truncated) {
      // The link carries a shortened message; put the full text on the clipboard.
      await navigator.clipboard.writeText(feedbackPlainText(draft)).catch(() => {});
    }
    try {
      await openExternalUrl(url);
      onNotify(truncated ? t("feedback.sentTruncated") : t("feedback.sent", { email: FEEDBACK_EMAIL }));
      onOpenChange(false);
    } catch (err) {
      onNotify(t("feedback.openFailed", { error: String(err), email: FEEDBACK_EMAIL }));
    }
  };

  /** Prefilled GitHub issue in the browser (needs a GitHub account; public). */
  const sendGithub = async () => {
    const { url, truncated } = buildGithubIssueUrl(draft);
    if (truncated) {
      await navigator.clipboard.writeText(feedbackPlainText(draft)).catch(() => {});
    }
    try {
      await openExternalUrl(url);
      onNotify(truncated ? t("feedback.githubOpenedTruncated") : t("feedback.githubOpened"));
      onOpenChange(false);
    } catch (err) {
      onNotify(String(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[480px] p-5">
        <DialogHeader>
          <DialogTitle>{t("feedback.title")}</DialogTitle>
          <DialogDescription>{t("feedback.desc", { email: FEEDBACK_EMAIL })}</DialogDescription>
        </DialogHeader>

        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder={t("feedback.placeholder")}
          rows={7}
          autoFocus
          className="mt-3 w-full resize-y rounded-lg border border-border bg-card px-3 py-2 text-[13px] leading-relaxed text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/25"
        />

        <label className="mt-2 flex items-center gap-2 text-[12px] text-muted-foreground">
          <input
            type="checkbox"
            checked={includeInfo}
            onChange={(e) => setIncludeInfo(e.target.checked)}
            className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
          />
          <span>
            {t("feedback.includeInfo", {
              info: `${version ? `v${version}` : "…"} · ${system}`,
            })}
          </span>
        </label>

        {recentLogs.length > 0 && (
          <div className="mt-1.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[12px] text-muted-foreground">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeLogs}
                  onChange={(e) => setIncludeLogs(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                />
                <span>{t("feedback.includeLogs", { count: recentLogs.length })}</span>
              </label>
              <button
                type="button"
                onClick={() => setPreviewLogs((v) => !v)}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <span>{t("feedback.previewLogs")}</span>
                <ChevronDown
                  className={`h-3 w-3 transition-transform ${previewLogs ? "rotate-180" : ""}`}
                />
              </button>
            </div>
            {previewLogs && (
              <pre className="max-h-28 overflow-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-[10.5px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-all">
                {recentLogs
                  .map((e) => `${e.timestamp} [${e.level}] [${e.scope}] ${e.message}`)
                  .join("\n")}
              </pre>
            )}
          </div>
        )}

        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void copy(FEEDBACK_EMAIL, t("feedback.emailCopied", { email: FEEDBACK_EMAIL }))}
            title={t("feedback.copyEmail")}
            className="inline-flex min-w-0 items-center gap-1 truncate rounded-md px-1.5 py-1 text-[12px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Copy className="h-3 w-3 shrink-0" />
            <span className="truncate font-mono">{FEEDBACK_EMAIL}</span>
          </button>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={empty}
              onClick={() => void copy(feedbackPlainText(draft), t("feedback.textCopied"))}
              title={t("feedback.copyTextHint", { email: FEEDBACK_EMAIL })}
            >
              {t("feedback.copyText")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={empty}
              onClick={() => void sendGithub()}
              title={t("feedback.githubHint")}
              className="gap-1.5"
            >
              <Github className="h-3.5 w-3.5" />
              {t("feedback.github")}
            </Button>
            <Button type="button" disabled={empty} onClick={() => void send()} className="gap-1.5">
              <Mail className="h-3.5 w-3.5" />
              {t("feedback.send")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
