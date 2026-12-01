import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { parseOgTagsFromHtml, type ParsedOgTags } from "@/services/import/parseOgTags";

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
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12_000);
        const res = await fetch(data.url, {
          redirect: "follow",
          signal: controller.signal,
          headers: {
            "User-Agent": agent,
            Accept: "text/html,application/xhtml+xml",
            "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
          },
        });
        clearTimeout(timeout);

        if (!res.ok) {
          lastError = `HTTP ${res.status}`;
          continue;
        }

        const html = await res.text();
        const og = parseOgTagsFromHtml(html);
        if (og.image || og.video) {
          return { ok: true as const, finalUrl: res.url, og, htmlLength: html.length };
        }
        if (!mejor || puntajeOg(og) > puntajeOg(mejor.og)) {
          mejor = { og, finalUrl: res.url, htmlLength: html.length };
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : "Error de red";
      }
    }

    if (mejor && puntajeOg(mejor.og) > 0) {
      return { ok: true as const, finalUrl: mejor.finalUrl, og: mejor.og, htmlLength: mejor.htmlLength };
    }
    return { ok: false as const, error: lastError };
  });
