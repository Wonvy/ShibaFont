import React from "react";
import { Copy, Webhook } from "lucide-react";
import type { ApiServerInfo } from "../types";
import { useI18n } from "../lib/i18n";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";

interface ApiDocsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiInfo: ApiServerInfo | null;
  onNotify: (msg: string) => void;
}

export const ApiDocsDialog: React.FC<ApiDocsDialogProps> = ({
  open,
  onOpenChange,
  apiInfo,
  onNotify,
}) => {
  const { t } = useI18n();
  const baseUrl = apiInfo?.baseUrl || "http://127.0.0.1:17890";
  const wsUrl = apiInfo?.wsUrl || "ws://127.0.0.1:17890/api/v1/ws";
  const token = apiInfo?.token || "<API_TOKEN>";

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(t("common.copied", { label }));
    } catch {
      onNotify(t("common.copyFailed"));
    }
  };

  const curlSample = `curl -H "Authorization: Bearer ${token}" "${baseUrl}/api/v1/fonts?q=syht"`;
  const sdkSample = `import { ShibaFontLocalClient } from "@shibafont/sdk";

const client = new ShibaFontLocalClient({ baseUrl: "${baseUrl}", token: "${token}" });
const fonts = await client.searchFonts({ q: "syht" });
await client.applyFont(fonts[0].id, "photoshop");
client.subscribeEvents((ev) => console.log("ShibaFont Event:", ev));`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Webhook className="h-4 w-4 text-primary" />
            <span>{t("api.title")}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="mt-2 space-y-3 text-xs">
          <div className="rounded-lg border border-border bg-card p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">HTTP Base URL</span>
              <div className="flex items-center gap-1.5">
                <code className="font-mono text-foreground">{baseUrl}</code>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => copy("HTTP Base URL", baseUrl)}
                >
                  <Copy className="h-3 w-3" />
                </Button>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t("api.wsPush")}</span>
              <div className="flex items-center gap-1.5">
                <code className="font-mono text-foreground">{wsUrl}</code>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => copy("WebSocket URL", wsUrl)}
                >
                  <Copy className="h-3 w-3" />
                </Button>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t("api.openapiSpec")}</span>
              <code className="font-mono text-primary">{baseUrl}/api/v1/openapi.json</code>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-card p-3 space-y-1">
            <div className="font-medium text-foreground mb-1">
              {t("api.coreEndpoints")}
            </div>
            <div className="font-mono text-[12px] text-muted-foreground space-y-0.5">
              <div>GET  /api/v1/fonts?q=syht&source=all</div>
              <div>GET  /api/v1/fonts/{"{id}"}/file</div>
              <div>GET  /api/v1/fonts/{"{id}"}/inspect</div>
              <div>POST /api/v1/fonts/resolve {"{ names: ['SourceHanSansCN-Bold'], installMode: 'install' }"}</div>
              <div>POST /api/v1/fonts/{"{id}"}/activate</div>
              <div>POST /api/v1/fonts/{"{id}"}/apply  {"{ target: 'powerpoint'|'photoshop'|'illustrator' }"}</div>
              <div>GET  /api/v1/fs/list?path=...</div>
              <div>GET  /api/v1/target</div>
              <div>WS   /api/v1/ws</div>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-muted-foreground">
              <span>{t("api.curlTitle")}</span>
              <Button size="sm" variant="ghost" onClick={() => copy("cURL", curlSample)}>
                <Copy className="h-3 w-3" />
                <span>{t("common.copy")}</span>
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-md border border-border bg-background p-2.5 font-mono text-[12px] text-foreground select-text">
              {curlSample}
            </pre>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-muted-foreground">
              <span>{t("api.sdkTitle")}</span>
              <Button size="sm" variant="ghost" onClick={() => copy("SDK", sdkSample)}>
                <Copy className="h-3 w-3" />
                <span>{t("common.copy")}</span>
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-md border border-border bg-background p-2.5 font-mono text-[12px] text-foreground select-text">
              {sdkSample}
            </pre>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
