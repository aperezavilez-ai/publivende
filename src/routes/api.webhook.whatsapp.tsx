import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getWhatsAppConfig } from "@/server/config";
import { findUserIdByPhoneNumberId } from "@/server/whatsapp/accounts";
import { processWhatsAppWebhook } from "@/server/whatsapp/inbound";

export const Route = createFileRoute("/api/webhook/whatsapp")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const cfg = getWhatsAppConfig();
        const url = new URL(request.url);
        const mode = url.searchParams.get("hub.mode");
        const token = url.searchParams.get("hub.verify_token");
        const challenge = url.searchParams.get("hub.challenge");
        // [CENTINELA FASE 3 — 2026-12-10] Sin valor por defecto:
        // si WHATSAPP_WEBHOOK_VERIFY_TOKEN no esta configurado,
        // la verificacion NUNCA se cumple (falla cerrada).
        const verifyToken = cfg?.verifyToken ?? process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;

        if (mode === "subscribe" && verifyToken && token === verifyToken) {
          return new Response(challenge ?? "", { status: 200 });
        }
        return new Response("Forbidden", { status: 403 });
      },
      POST: async ({ request }) => {
        // [FIRMA — 2026-11-30] Si META_APP_SECRET esta configurada,
        // Meta firma cada aviso con x-hub-signature-256 (HMAC del
        // cuerpo crudo) y un aviso sin firma valida se rechaza: sin
        // esto, cualquiera podia fingir un mensaje de WhatsApp.
        // Sin la variable, el comportamiento anterior se mantiene
        // para no romper el Vendedor IA en vivo.
        const rawBody = await request.text();
        const appSecret = process.env.META_APP_SECRET;
        if (appSecret) {
          const firma = request.headers.get("x-hub-signature-256") ?? "";
          const esperada =
            "sha256=" + createHmac("sha256", appSecret).update(rawBody).digest("hex");
          const a = Buffer.from(firma);
          const b = Buffer.from(esperada);
          if (a.length !== b.length || !timingSafeEqual(a, b)) {
            return new Response("Invalid signature", { status: 401 });
          }
        }
        let body: {
          entry?: {
            changes?: {
              value?: {
                metadata?: { phone_number_id?: string };
                messages?: Array<{
                  from: string;
                  id: string;
                  timestamp: string;
                  type: string;
                  text?: { body: string };
                }>;
              };
            }[];
          }[];
        };
        try {
          body = JSON.parse(rawBody) as typeof body;
        } catch {
          return new Response("OK", { status: 200 });
        }

        const phoneNumberId = body.entry?.[0]?.changes?.[0]?.value?.metadata?.phone_number_id;
        const message = body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];

        if (!phoneNumberId || !message || message.type !== "text") {
          return new Response("OK", { status: 200 });
        }

        const userId = await findUserIdByPhoneNumberId(phoneNumberId);
        if (!userId) {
          return new Response("OK", { status: 200 });
        }

        await processWhatsAppWebhook(userId, message);
        return new Response("OK", { status: 200 });
      },
    },
  },
});
