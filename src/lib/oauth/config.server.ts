import process from "node:process";
import { randomBytes } from "node:crypto";

import { providerForRed as providerForRedShared, type OAuthProvider } from "./providers";
import { resolveAppBaseUrl } from "@/lib/app-url";
import type { Red } from "@/lib/mock/types";

export type { OAuthProvider };
export { providerForRedShared as providerForRed };

export function getAppBaseUrl(): string {
  return resolveAppBaseUrl();
}

let secretoEfimero: string | null = null;

export function getOAuthStateSecret(): string {
  const secret = process.env.OAUTH_STATE_SECRET ?? process.env.META_APP_SECRET;
  if (secret) return secret;
  // [CENTINELA FASE 3 — 2026-12-10] Fuera el respaldo conocido
  // que vivia aqui: el state de OAuth se firma con esta llave
  // y un valor publico lo volvia falsificable. En
  // produccion la ausencia es un error declarado; fuera de
  // produccion se firma con una llave efimera por proceso (los
  // states no sobreviven un reinicio, y es solo local).
  if (process.env.NODE_ENV === "production") {
    throw new Error("OAUTH_STATE_SECRET (o META_APP_SECRET) no configurado");
  }
  if (!secretoEfimero) {
    secretoEfimero = randomBytes(32).toString("hex");
  }
  return secretoEfimero;
}

export function getMetaScopesForRed(red: Red): string[] {
  // Meta requiere pages_show_list, pages_read_engagement, pages_manage_posts
  // y read_insights (metricas de la Pagina) e instagram_basic,
  // instagram_content_publish para conectar ambas redes a la vez.
  // [PERFIL — LIMITE DE META, 2026-11-30] user_posts NO se pide:
  // probado en vivo en la consola de Meta — esta app (tipo negocio,
  // con Inicio de sesion para empresas) no puede agregar el caso de
  // uso que habilita user_posts (Meta solo ofrece 4 casos mas y dice
  // que haria falta otra app), asi que pedirlo rompe TODA conexion
  // de Facebook con "Invalid Scopes: user_posts". Los posts de
  // PERFIL personal quedan fuera del alcance de la API para esta
  // app; el importador lo declara con honestidad (ver facebook-post).
  const base = [
    "pages_show_list",
    "pages_read_engagement",
    "pages_manage_posts",
    "read_insights",
  ];
  if (red === "instagram" || red === "facebook") {
    return [...base, "instagram_basic", "instagram_content_publish"];
  }
  return base;
}

export function getMetaOAuthConfig() {
  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) return null;
  // Meta tiene registrada en la lista blanca oficial https://www.publivende.mx/facebook/callback
  const baseUrl =
    process.env.NODE_ENV === "production" || process.env.VERCEL === "1"
      ? "https://www.publivende.mx"
      : getAppBaseUrl();
  return {
    appId,
    appSecret,
    redirectUri: `${baseUrl}/facebook/callback`,
    scopes: getMetaScopesForRed("facebook"),
  };
}

export function getGoogleOAuthConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: `${getAppBaseUrl()}/oauth/callback/google`,
    scopes: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/userinfo.profile",
    ],
  };
}

export function getTikTokOAuthConfig() {
  const clientKey = process.env.TIKTOK_CLIENT_KEY;
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET;
  if (!clientKey || !clientSecret) return null;
  return {
    clientKey,
    clientSecret,
    redirectUri: `${getAppBaseUrl()}/oauth/callback/tiktok`,
    scopes: ["user.info.basic", "user.info.stats", "video.publish", "video.upload", "video.list"],
  };
}

export function isOAuthConfigured(provider: OAuthProvider): boolean {
  if (provider === "meta") return !!getMetaOAuthConfig();
  if (provider === "google") return !!getGoogleOAuthConfig();
  return !!getTikTokOAuthConfig();
}
