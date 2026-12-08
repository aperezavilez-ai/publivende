import OpenAI from "openai";
import { getMeaiKey, getMeaiModel, isRealAIEnabled } from "../config";
import { generateCardImage } from "../publish/card-image";
import { stageDataUrlMedia } from "../publish/host-media";

export interface AiHealth {
  ok: boolean;
  checkedAt: string;
  ms: number;
  /** El proveedor esta LENTO (timeout), no caido: veredicto ambar. */
  lento?: boolean;
  /** Causa legible del fallo; SOLO se expone al administrador. */
  motivo?: string;
}

let cache: { at: number; health: AiHealth } | null = null;
const CACHE_MS = 600_000;
const CACHE_CORTO_MS = 60_000;

/**
 * [SALUD IA — 2026-11-29] Sonda REAL del cerebro: hace una
 * llamada minima de generacion por el mismo camino que usa el
 * producto (misma llave, mismo modelo) y dice la verdad — antes
 * de esta sonda, si el proveedor no respondia, TODO degradaba
 * en silencio a plantillas deterministicas y el usuario nunca
 * sabia si hablaba con el cerebro o con el respaldo.
 * El veredicto bueno se guarda 10 minutos y el malo 60 s,
 * para no pagar una llamada por cada vistazo a la Cabina ni
 * dejar pegado un mal momento del proveedor.
 * [LENTITUD — 2026-12-07] Un timeout NO es una caida: ME AI
 * tuvo ratos de >30 s en la llamada minima y luego volvio a
 * 5 s. El timeout se reporta como veredicto LENTO (ambar) y
 * solo un error duro (llave, 403, modelo) es SIN RESPUESTA.
 */
export async function probeAiHealth(force = false): Promise<AiHealth> {
  const now = Date.now();
  if (!force && cache && now - cache.at < (cache.health.ok ? CACHE_MS : CACHE_CORTO_MS)) return cache.health;

  let health: AiHealth;
  if (!isRealAIEnabled()) {
    health = {
      ok: false,
      checkedAt: new Date().toISOString(),
      ms: 0,
      motivo: "La llave de IA no esta configurada en el servidor.",
    };
  } else {
    const t0 = Date.now();
    try {
      const ai = new OpenAI({
        apiKey: getMeaiKey(),
        baseURL: "https://api.meai.cloud/v1",
        timeout: 30_000,
        maxRetries: 0,
      });
      const res = await ai.chat.completions.create({
        model: getMeaiModel(),
        messages: [{ role: "user", content: "ok" }],
        max_tokens: 1,
      });
      const ok = (res.choices?.length ?? 0) > 0;
      health = {
        ok,
        checkedAt: new Date().toISOString(),
        ms: Date.now() - t0,
        ...(ok ? {} : { motivo: "El proveedor respondio sin contenido." }),
      };
    } catch (e) {
      const base = e instanceof Error ? e.message.slice(0, 120) : "Error desconocido de IA.";
      const esTimeout = /timed out|timeout/i.test(base);
      // Si la llamada fallo, la sonda pregunta al proveedor que
      // modelos SI acepta esta llave (con la misma llave, en el
      // servidor): el admin elige con el dato, no adivinando.
      let modelos = "";
      if (!esTimeout) try {
        const catalogo = new OpenAI({
          apiKey: getMeaiKey(),
          baseURL: "https://api.meai.cloud/v1",
          timeout: 30_000,
          maxRetries: 0,
        });
        const list = await catalogo.models.list();
        const ids = list.data.map((m) => m.id).filter(Boolean).slice(0, 12);
        if (ids.length) modelos = ` Modelos con acceso en esta llave: ${ids.join(", ")}`;
      } catch {
        /* el catalogo es un extra: si falla, queda la causa original */
      }
      health = esTimeout
        ? {
            ok: false,
            lento: true,
            checkedAt: new Date().toISOString(),
            ms: Date.now() - t0,
            motivo:
              "El proveedor esta LENTO: no contesto una llamada minima en 30 s. No es una caida: la Cabina espera minutos y reintenta, asi que puede tardar pero trabaja. Si persiste por horas, es el proveedor (ME AI), no Publivende.",
          }
        : {
            ok: false,
            checkedAt: new Date().toISOString(),
            ms: Date.now() - t0,
            motivo: (base + modelos).slice(0, 400),
          };
    }
  }

  cache = { at: now, health };
  return health;
}

export interface AiImageHealth {
  ok: boolean;
  checkedAt: string;
  ms: number;
  /** Paso donde se corto la cadena; SOLO se expone al administrador. */
  paso?: "generacion" | "hospedaje";
  /** Causa legible del fallo; SOLO se expone al administrador. */
  motivo?: string;
}

let imageCache: { at: number; health: AiImageHealth } | null = null;
const IMAGE_CACHE_MS = 10 * 60_000;

/**
 * [SALUD IMAGEN — 2026-12-07] Sonda REAL de la imagen de los
 * posts: corre UNA vez el camino completo que usa asegurarImagen
 * (componer la tarjeta de diseno de la casa + hospedarla en el
 * bucket publico) y dice la verdad con la causa exacta. La imagen
 * ya NO depende del proveedor de IA: la sonda original probo que
 * la cuenta de ME AI no tiene NINGUN modelo de imagen («403 This
 * token has no access to model gpt-image-1»), asi que la tarjeta
 * es motor propio (ffmpeg + fuente de marca) y esta sonda lo
 * verifica de punta a punta. Cache de 10 minutos.
 */
export async function probeImageHealth(userId: string, force = false): Promise<AiImageHealth> {
  const now = Date.now();
  if (!force && imageCache && now - imageCache.at < IMAGE_CACHE_MS) return imageCache.health;

  let health: AiImageHealth;
  const t0 = Date.now();
  try {
    const img = await generateCardImage({
      nicho: "negocios locales",
      etiqueta: "SONDA · TARJETA DE LA CASA",
      titular: "Sonda de la casa: la tarjeta de diseno se genera y se hospeda.",
      bajada: [
        "La casa que difunde tu negocio",
        "en Facebook, Instagram, TikTok y YouTube",
      ],
    });
    const publicUrl = await stageDataUrlMedia(
      userId,
      `data:image/png;base64,${img.b64}`,
    );
    if (!publicUrl) {
      health = {
        ok: false,
        checkedAt: new Date().toISOString(),
        ms: Date.now() - t0,
        paso: "hospedaje",
        motivo: "La tarjeta SI se genero, pero el hospedaje no devolvio una URL publica.",
      };
    } else {
      health = { ok: true, checkedAt: new Date().toISOString(), ms: Date.now() - t0 };
    }
  } catch (e) {
    health = {
      ok: false,
      checkedAt: new Date().toISOString(),
      ms: Date.now() - t0,
      paso: "generacion",
      motivo: (e instanceof Error ? e.message : "Error desconocido generando la tarjeta.").slice(0, 400),
    };
  }

  imageCache = { at: now, health };
  return health;
}
