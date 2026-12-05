import React, { useEffect, useState } from "react";
import { BookOpenCheck, ExternalLink, Loader2, ShieldAlert } from "lucide-react";
import type { FontRecord, LicenseReferenceDetail } from "../types";
import { getLicenseReference, openExternalUrl } from "../lib/tauri";
import { useI18n } from "../lib/i18n";
import {
  REFERENCE_USE_KEYS,
  blockReasonKey,
  isPublicDownloadBlocked,
  useCodeAt,
  type UseCode,
} from "../lib/licenseReference";
import { cn } from "../lib/utils";

/** Values in the maoken data are Chinese words; map them to i18n keys. */
const VALUE_KEYS: Record<string, string> = {
  可以: "ref.val.yes",
  不可: "ref.val.no",
  未知: "ref.val.unknown",
  有条件: "ref.val.conditional",
  未声明: "ref.val.unstated",
  见协议: "ref.val.seeLicense",
  见声明: "ref.val.seeStatement",
};

function valueTone(v: string): string {
  if (v === "可以") return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400";
  if (v === "不可") return "bg-rose-500/15 text-rose-600 dark:text-rose-400";
  if (v === "有条件") return "bg-amber-500/15 text-amber-600 dark:text-amber-400";
  return "bg-muted text-muted-foreground";
}

function useTone(code: UseCode): string {
  if (code === "Y") return "bg-emerald-500";
  if (code === "N") return "bg-rose-500";
  return "bg-muted-foreground/40";
}

interface Props {
  font: FontRecord;
}

/** maoken.com license reference for the font, when its family is in the built-in table. */
export const LicenseReferenceCard: React.FC<Props> = ({ font }) => {
  const { t } = useI18n();
  const ref = font.licenseRef;
  const [detail, setDetail] = useState<LicenseReferenceDetail | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!ref) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    getLicenseReference(ref.refId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ref?.refId]);

  if (!ref) return null;
  const blocked = isPublicDownloadBlocked(font);
  const val = (v: string) => (VALUE_KEYS[v] ? t(VALUE_KEYS[v]) : v || "—");
  const open = (url: string) => {
    openExternalUrl(url).catch(() => {});
  };

  const params: Array<{ label: string; value: string }> = detail
    ? [
        { label: t("ref.embed"), value: detail.embed },
        { label: t("ref.modify"), value: detail.modify },
        { label: t("ref.redistribute"), value: detail.redistribute },
        { label: t("ref.sell"), value: detail.sell },
      ]
    : [
        { label: t("ref.embed"), value: ref.embed },
        { label: t("ref.modify"), value: ref.modify },
        { label: t("ref.redistribute"), value: ref.redistribute },
      ];

  return (
    <div className="rounded-xl bg-background/50 p-3.5 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold tracking-[-0.01em] text-foreground/85">
          <BookOpenCheck className="h-3.5 w-3.5 text-primary" />
          <span>{t("ref.title")}</span>
        </div>
        <span className="rounded-md bg-primary/15 px-1.5 py-0.5 text-[11px] font-medium text-primary">
          {ref.license}
        </span>
      </div>

      {blocked && (
        <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-2.5 py-2 text-[12px] text-amber-700 dark:text-amber-300">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <p>{t("ref.blockedBanner", { reason: t(blockReasonKey(ref)) })}</p>
            <button
              type="button"
              onClick={() => open(ref.getUrl)}
              className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-1 font-medium hover:bg-amber-500/25"
            >
              <ExternalLink className="h-3 w-3" />
              {t("ref.getElsewhere")}
            </button>
          </div>
        </div>
      )}

      {detail?.note && (
        <div className="flex items-center gap-2">
          <span className="w-14 shrink-0 text-muted-foreground">{t("ref.commercial")}</span>
          <span className="text-foreground">{detail.note}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
        {params.map((p) => (
          <div key={p.label} className="flex items-center gap-2">
            <span className="w-14 shrink-0 text-muted-foreground">{p.label}</span>
            <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-medium", valueTone(p.value))}>
              {val(p.value)}
            </span>
          </div>
        ))}
      </div>

      {loading && !detail && (
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          {t("ref.loading")}
        </div>
      )}

      {detail && (
        <>
          <div className="space-y-1">
            <span className="block text-[11px] text-muted-foreground">{t("ref.uses")}</span>
            <div className="grid grid-cols-3 gap-x-2 gap-y-1">
              {REFERENCE_USE_KEYS.map((key) => {
                const code = useCodeAt(detail.uses, detail.useOrder, key);
                return (
                  <span
                    key={key}
                    className="flex items-center gap-1.5 truncate text-[11.5px] text-foreground/80"
                    title={code === "Y" ? t("ref.val.yes") : code === "N" ? t("ref.val.no") : t("ref.val.unknown")}
                  >
                    <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", useTone(code))} />
                    <span className="truncate">{t(`ref.use.${key}`)}</span>
                  </span>
                );
              })}
            </div>
          </div>

          {detail.conditions && (
            <div className="space-y-0.5">
              <span className="block text-[11px] text-muted-foreground">{t("ref.conditions")}</span>
              <p className="text-[12px] text-foreground/85">{detail.conditions}</p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => open(detail.pageUrl)}
              className="inline-flex items-center gap-1 rounded-md bg-surface/75 px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-accent/70 hover:text-foreground"
            >
              <ExternalLink className="h-3 w-3" />
              {t("ref.pageLink")}
            </button>
            {detail.sources[0] && (
              <button
                type="button"
                onClick={() => open(detail.sources[0])}
                className="inline-flex items-center gap-1 rounded-md bg-surface/75 px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-accent/70 hover:text-foreground"
              >
                <ExternalLink className="h-3 w-3" />
                {t("ref.sourceLink")}
              </button>
            )}
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground/80">
            {t("ref.footer", { date: detail.crawledAt })}
          </p>
        </>
      )}
    </div>
  );
};
