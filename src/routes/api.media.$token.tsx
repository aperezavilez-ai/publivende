import { createFileRoute } from "@tanstack/react-router";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { isProductionMode } from "@/server/config";
import { firmaMediaValida } from "@/server/security/media-sign";
import { esMimePermitido } from "@/server/publish/host-media";

export const Route = createFileRoute("/api/media/$token")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        if (!isProductionMode()) {
          return new Response("Media hosting requiere producción", { status: 503 });
        }

        const token = params.token;
        if (!token || !/^[a-f0-9]{32}$/.test(token)) {
          return new Response("Not found", { status: 404 });
        }

        // [CENTINELA FASE 3 — vuln-0005/0006, 2026-12-10] La URL
        // debe venir FIRMADA y vigente (la firma la emite el
        // servidor al hospedar); sin ella no se sirve nada,
        // aunque el id exista. Y lo que se sirve nunca se
        // interpreta como pagina: nosniff siempre y descarga
        // forzada para cualquier tipo fuera de la lista blanca
        // (filas viejas incluidas).
        const url = new URL(request.url);
        if (!firmaMediaValida(token, url.searchParams.get("exp"), url.searchParams.get("sig"))) {
          return new Response("Not found", { status: 404 });
        }

        const db = getDb();
        const rows = await db
          .select()
          .from(schema.hostedMedia)
          .where(eq(schema.hostedMedia.id, token))
          .limit(1);
        const row = rows[0];
        if (!row) return new Response("Not found", { status: 404 });

        const body = Buffer.from(row.dataBase64, "base64");
        const headers: Record<string, string> = {
          "Content-Type": row.mimeType,
          "Cache-Control": "private, max-age=3600",
          "X-Content-Type-Options": "nosniff",
        };
        if (!esMimePermitido(row.mimeType)) {
          headers["Content-Disposition"] = "attachment";
        }
        return new Response(body, { headers });
      },
    },
  },
});
