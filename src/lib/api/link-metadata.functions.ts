import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { parseOgTagsFromHtml, type ParsedOgTags } from "@/services/import/parseOgTags";
import { fetchEgreso } from "@/server/security/egress";

const BOT_AGENTS = [
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  "Twitterbot/1.0",
];

function puntajeOg(og: ParsedOgTags): number {
  return (og.image ? 4 : 0) + (og.video ? 4 : 0) + (og.title ? 2 : 0) + (og.description ? 1 : 0);
}

export const scrapeLinkOgTags = createServerFn({ method: "POST" })
  .inputValidator(z.object({ url: z.string().url() }))
  .handler(async ({ data }) => {
    let lastError = "No se pudo leer el enlace";
    // [LINK UNIVERSAL — 2026-12-01] Un HTTP 200 con el OG VACIO ya no
    // cuenta como exito: algunas paginas le sirven al primer agente
    // una version sin etiquetas y la tarjeta salia en blanco. Se
    // prueba con cada agente y se devuelve el mejor OG encontrado;
    // solo se corta antes si ya trae imagen o video (la tarjeta se
    // puede armar).
    let mejor: { og: ParsedOgTags; finalUrl: string; htmlLength: number } | null = null;

    for (const agent of BOT_AGENTS) {
      // [CENTINELA FASE 2 — SSRF, 2026-12-10] El raspado del link
      // pasa por la politica unica de egreso: la URL la escribe el
      // usuario y no puede apuntar a direcciones internas.
      const r = await fetchEgreso(data.url, {
        headers: {
          "User-Agent": agent,
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
        },
        timeoutMs: 12_000,
      });

      if (!r.ok) {
        lastError = r.motivo;
        continue;
      }

      const html = r.buffer.toString("utf-8");
      const og = parseOgTagsFromHtml(html);
      if (og.image || og.video) {
        return { ok: true as const, finalUrl: r.finalUrl, og, htmlLength: html.length };
      }
      if (!mejor || puntajeOg(og) > puntajeOg(mejor.og)) {
        mejor = { og, finalUrl: r.finalUrl, htmlLength: html.length };
      }
    }

    if (mejor && puntajeOg(mejor.og) > 0) {
      return { ok: true as const, finalUrl: mejor.finalUrl, og: mejor.og, htmlLength: mejor.htmlLength };
    }
    return { ok: false as const, error: lastError };
  });
