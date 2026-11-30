import OpenAI from "openai";
import { getMeaiKey, getMeaiModel, isRealAIEnabled } from "../config";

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
      health = {
        ok: false,
        checkedAt: new Date().toISOString(),
        ms: Date.now() - t0,
        motivo: e instanceof Error ? e.message.slice(0, 160) : "Error desconocido de IA.",
      };
    }
  }

  cache = { at: now, health };
  return health;
}
