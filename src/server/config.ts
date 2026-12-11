import process from "node:process";

export function isProductionMode(): boolean {
  return !!(
    (process.env.DATABASE_URL || (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)) &&
    process.env.SESSION_SECRET
  );
}

export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET no configurado");
  return secret;
}

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL no configurado");
  return url;
}

export function getMeaiKey(): string | undefined {
  return process.env.MEAI_API_KEY;
}

export function getMeaiModel(): string {
  return process.env.MEAI_MODEL || "claude-haiku-4-5";
}

export function getWhatsAppConfig() {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const verifyToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
  if (!token || !phoneNumberId) return null;
  // [CENTINELA FASE 3 — 2026-12-10] Sin token de verificacion por
  // defecto: el valor conocido y publico que vivia aqui dejaba
  // que cualquiera verificara un webhook falso. Sin la variable,
  // el campo queda vacio y la verificacion nunca se cumple.
  return { token, phoneNumberId, verifyToken };
}

export function getMercadoPagoToken(): string | undefined {
  return process.env.MERCADOPAGO_ACCESS_TOKEN;
}

export function isRealPublishEnabled(): boolean {
  return isProductionMode();
}

export function isRealWhatsAppEnabled(): boolean {
  return !!getWhatsAppConfig() || !!process.env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID;
}

export function isRealAIEnabled(): boolean {
  return !!getMeaiKey();
}

export function isRealPaymentsEnabled(): boolean {
  return !!getMercadoPagoToken();
}

export function getCronSecret(): string | undefined {
  return process.env.CRON_SECRET;
}

/**
 * [FASE 1 — Descubrimiento real] Proveedor de búsqueda web para descubrir
 * grupos y páginas públicos de Facebook por nicho. Sin llave configurada el
 * motor NO inventa resultados: reporta "sin proveedor" y no escribe nada.
 */
export function getSearchConfig():
  | { provider: "serpapi"; apiKey: string }
  | { provider: "brave"; apiKey: string }
  | null {
  const serp = process.env.SERPAPI_API_KEY;
  if (serp) return { provider: "serpapi", apiKey: serp };
  const brave = process.env.BRAVE_SEARCH_API_KEY;
  if (brave) return { provider: "brave", apiKey: brave };
  return null;
}
