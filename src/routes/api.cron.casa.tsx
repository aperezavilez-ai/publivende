import { createFileRoute } from "@tanstack/react-router";
import { getCronSecret } from "@/server/config";
import { isProductionMode } from "@/server/config";
import { asegurarProgramaCasa } from "@/server/casa/programa-casa";

function verifyCron(request: Request): boolean {
  const secret = getCronSecret();
  if (!secret) return false;
  const auth = request.headers.get("Authorization");
  return auth === `Bearer ${secret}`;
}

export const Route = createFileRoute("/api/cron/casa")({
  component: () => (
    <div className="p-8 text-center text-muted-foreground">Cron programa de la casa</div>
  ),
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isProductionMode()) {
          return Response.json({ error: "Requiere DATABASE_URL" }, { status: 503 });
        }
        if (!verifyCron(request)) {
          return Response.json({ error: "No autorizado" }, { status: 401 });
        }

        const result = await asegurarProgramaCasa();
        return Response.json({
          ok: result.ok,
          creados: result.creados,
          yaCubiertos: result.yaCubiertos,
          fallos: result.fallos,
          ...(result.error ? { error: result.error } : {}),
          at: new Date().toISOString(),
        });
      },
    },
  },
});
