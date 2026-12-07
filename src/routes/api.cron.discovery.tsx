import { createFileRoute } from "@tanstack/react-router";
import { getCronSecret, isProductionMode } from "@/server/config";
import { runDiscovery } from "@/server/discovery/engine";
import { explorarNichosNuevos } from "@/server/discovery/explorar";

/**
 * [FASE 1 — Descubrimiento real] Pasada semanal automática (lunes 05:00 UTC,
 * registrada en vercel.json): refresca el directorio de grupos y páginas
 * públicos por nicho desde el índice web. Sin proveedor de búsqueda
 * configurado, responde el error y no escribe nada.
 * [EXPLORACION — 2026-12-07] La misma pasada explora nichos NUEVOS:
 * la IA propone giros que el catalogo no tiene y el scraping los
 * verifica; el mapa crece solo con evidencia (>= 5 comunidades).
 */

function verifyCron(request: Request): boolean {
  const secret = getCronSecret();
  if (!secret) return false;
  return request.headers.get("Authorization") === `Bearer ${secret}`;
}

export const Route = createFileRoute("/api/cron/discovery")({
  component: () => (
    <div className="p-8 text-center text-muted-foreground">Cron descubrimiento real por nicho</div>
  ),
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isProductionMode()) {
          return Response.json({ error: "Requiere base de datos" }, { status: 503 });
        }
        if (!verifyCron(request)) {
          return Response.json({ error: "No autorizado" }, { status: 401 });
        }
        const res = await runDiscovery();
        const exploracion = res.ok
          ? await explorarNichosNuevos().catch((e) => ({
              ok: false as const,
              error: e instanceof Error ? e.message : "La exploracion fallo.",
            }))
          : null;
        return Response.json(
          { ...res, exploracion, at: new Date().toISOString() },
          { status: res.ok ? 200 : 503 },
        );
      },
    },
  },
});
