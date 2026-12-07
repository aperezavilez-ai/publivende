import OpenAI from "openai";
import { getMeaiKey, getMeaiModel, isRealAIEnabled } from "../config";
import { generatePostImageOpenAI } from "./openai";
import { ensurePublicMediaUrl, stageDataUrlMedia } from "../publish/host-media";

export interface AiHealth {
  ok: boolean;
  checkedAt: string;
  ms: number;
  /** Causa legible del fallo; SOLO se expone al administrador. */
  motivo?: string;
}

let cache: { at: number; health: AiHealth } | null = null;
const CACHE_MS = 60_000;

/**
 * [SALUD IA — 2026-11-29] Sonda REAL del cerebro: hace una
 * llamada minima de generacion por el mismo camino que usa el
 * producto (misma llave, mismo modelo) y dice la verdad — antes
 * de esta sonda, si el proveedor no respondia, TODO degradaba
 * en silencio a plantillas deterministicas y el usuario nunca
 * sabia si hablaba con el cerebro o con el respaldo.
 * El resultado se guarda 60 s para no pagar una llamada por
 * cada vistazo a la Cabina.
 */
export async function probeAiHealth(force = false): Promise<AiHealth> {
  const now = Date.now();
  if (!force && cache && now - cache.at < CACHE_MS) return cache.health;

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
        timeout: 10_000,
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
      // Si la llamada fallo, la sonda pregunta al proveedor que
      // modelos SI acepta esta llave (con la misma llave, en el
      // servidor): el admin elige con el dato, no adivinando.
      let modelos = "";
      try {
        const catalogo = new OpenAI({
          apiKey: getMeaiKey(),
          baseURL: "https://api.meai.cloud/v1",
          timeout: 10_000,
          maxRetries: 0,
        });
        const list = await catalogo.models.list();
        const ids = list.data.map((m) => m.id).filter(Boolean).slice(0, 12);
        if (ids.length) modelos = ` Modelos con acceso en esta llave: ${ids.join(", ")}`;
      } catch {
        /* el catalogo es un extra: si falla, queda la causa original */
      }
      health = {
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
 * [SALUD IMAGEN IA — 2026-12-07] Sonda REAL de la imagen de los
 * posts: corre UNA vez el camino completo que usa asegurarImagen
 * (generar con el proveedor + hospedar en el bucket publico) y
 * dice la verdad con la causa exacta. Nace porque la generacion
 * fallaba en silencio (catch vacio en el motor) y TODOS los posts
 * de la casa salian solo texto en Facebook, sin que nadie viera
 * por que. Si la generacion falla, la sonda ademas pregunta al
 * proveedor que modelos de IMAGEN si acepta esta llave, para
 * corregir con el dato y no adivinando. Cache de 10 minutos: la
 * sonda no quema una imagen por cada vistazo del admin.
 */
export async function probeImageHealth(userId: string, force = false): Promise<AiImageHealth> {
  const now = Date.now();
  if (!force && imageCache && now - imageCache.at < IMAGE_CACHE_MS) return imageCache.health;

  let health: AiImageHealth;
  if (!isRealAIEnabled()) {
    health = {
      ok: false,
      checkedAt: new Date().toISOString(),
      ms: 0,
      paso: "generacion",
      motivo: "La llave de IA no esta configurada en el servidor.",
    };
  } else {
    const t0 = Date.now();
    try {
      const img = await generatePostImageOpenAI({
        nicho: "negocios locales",
        negocio: "PubliVende",
        tema: "consejo del dia para negocios locales",
      });
      let publicUrl: string | null = null;
      if (img.b64) {
        publicUrl = await stageDataUrlMedia(userId, `data:image/png;base64,${img.b64}`);
      } else if (img.url) {
        publicUrl = await ensurePublicMediaUrl(userId, img.url);
      }
      if (!publicUrl) {
        health = {
          ok: false,
          checkedAt: new Date().toISOString(),
          ms: Date.now() - t0,
          paso: "hospedaje",
          motivo: "La imagen SI se genero, pero el hospedaje no devolvio una URL publica.",
        };
      } else {
        health = { ok: true, checkedAt: new Date().toISOString(), ms: Date.now() - t0 };
      }
    } catch (e) {
      const base = e instanceof Error ? e.message.slice(0, 160) : "Error desconocido generando la imagen.";
      let modelos = "";
      try {
        const catalogo = new OpenAI({
          apiKey: getMeaiKey(),
          baseURL: "https://api.meai.cloud/v1",
          timeout: 10_000,
          maxRetries: 0,
        });
        const list = await catalogo.models.list();
        const ids = list.data.map((m) => m.id).filter(Boolean);
        const deImagen = ids.filter((id) =>
          /image|dall|flux|imagen|stable|midjourney|seedream|nano/i.test(id),
        );
        modelos = deImagen.length
          ? ` Modelos de imagen con acceso en esta llave: ${deImagen.slice(0, 8).join(", ")}.`
          : " Esta llave no ve NINGUN modelo de imagen en el catalogo del proveedor.";
      } catch {
        /* el catalogo es un extra: si falla, queda la causa original */
      }
      health = {
        ok: false,
        checkedAt: new Date().toISOString(),
        ms: Date.now() - t0,
        paso: "generacion",
        motivo: (base + modelos).slice(0, 400),
      };
    }
  }

  imageCache = { at: now, health };
  return health;
}
