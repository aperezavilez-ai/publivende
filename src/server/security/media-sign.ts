import { createHmac, timingSafeEqual } from "node:crypto";
import { getSessionSecret } from "@/server/config";

// [CENTINELA FASE 3 — vuln-0005, 2026-12-10] Los medios servidos
// por /api/media/<id> ya no viven detras de una URL eterna sin
// firma que cualquiera puede abrir para siempre: cada URL nace
// firmada (HMAC con el secreto de sesion) y con caducidad de
// 7 dias. Ese hospedaje es un puente para que las plataformas
// traigan el archivo al momento de publicar, no un archivo
// publico permanente. Sin firma valida, o vencida: no se sirve.

const VIDA_MS = 7 * 24 * 60 * 60 * 1000;

function firmar(id: string, exp: number): string {
  return createHmac("sha256", getSessionSecret())
    .update(`media:${id}:${exp}`)
    .digest("base64url");
}

export function urlMediaFirmada(appUrl: string, id: string): string {
  const exp = Date.now() + VIDA_MS;
  return `${appUrl}/api/media/${id}?exp=${exp}&sig=${firmar(id, exp)}`;
}

export function firmaMediaValida(id: string, expRaw: string | null, sig: string | null): boolean {
  if (!expRaw || !sig) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const esperada = firmar(id, exp);
  const a = Buffer.from(sig);
  const b = Buffer.from(esperada);
  return a.length === b.length && timingSafeEqual(a, b);
}
