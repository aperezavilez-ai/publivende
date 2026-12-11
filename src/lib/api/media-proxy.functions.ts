import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { verifySessionToken } from "@/server/auth/crypto";
import { fetchEgreso } from "@/server/security/egress";

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
];

// Un rechazo de la politica de egreso no se cura cambiando el
// agente: la rotacion solo tiene sentido ante fallos del origen.
function esRechazoDePolitica(motivo: string): boolean {
  return /interna|no permitid|invalida|apunta a/.test(motivo);
}

export const proxyExternalMedia = createServerFn({ method: "POST" })
  .inputValidator(z.object({ url: z.string().url(), token: z.string().optional() }))
  .handler(async ({ data }) => {
    // [CENTINELA FASE 2 — SSRF, 2026-12-10] Antes cualquiera, sin
    // sesion, podia pedirle al servidor que trajera cualquier URL
    // y le devolviera los bytes (CVSS 8.6). Ahora: sesion valida
    // y la politica unica de egreso (nada de IPs internas ni de
    // metadata, DNS y redirecciones validados, topes de tamano
    // y de tiempo).
    const session = data.token ? await verifySessionToken(data.token) : null;
    if (!session) return { ok: false as const, error: "Sesión inválida" };

    let lastError = "Error desconocido";
    const isFacebook = /fbcdn\.net|facebook\.com|instagram\.com/i.test(data.url);

    for (const ua of USER_AGENTS) {
      const r = await fetchEgreso(data.url, {
        headers: {
          "User-Agent": ua,
          Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
          ...(isFacebook ? { Referer: "https://www.facebook.com/" } : {}),
        },
      });

      if (!r.ok) {
        lastError = r.motivo;
        if (esRechazoDePolitica(r.motivo)) break;
        continue;
      }

      const type = r.contentType || "image/jpeg";
      if (!type.startsWith("image/") && !type.startsWith("video/")) {
        lastError = `Tipo no válido: ${type}`;
        continue;
      }

      if (r.buffer.length < 50) {
        lastError = "Archivo demasiado pequeño";
        continue;
      }

      return { ok: true as const, dataUrl: `data:${type};base64,${r.buffer.toString("base64")}` };
    }

    return { ok: false as const, error: lastError };
  });
