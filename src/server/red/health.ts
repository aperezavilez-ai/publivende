import { getFreshOAuthAccount } from "@/server/auth/token-refresh";
import type { Red } from "@/lib/mock/types";
import { getFreshHubToken, listHubChannels, listOfficialOAuthChannels } from "./channels";

/**
 * [SALUD DE LA RED — 2026-11-30] Sonda REAL de los tokens con los
 * que Publivende publica, con la misma prioridad que usa el
 * publicador (canal hub activo primero; si no, la cuenta oficial
 * OAuth del administrador). Hasta hoy una red podia morir en
 * silencio (token revocado o vencido) y se descubria cuando una
 * publicacion fallaba. La sonda lo dice antes, con la causa, y el
 * panel Red PubliVende la muestra al administrador. Cache de 60 s
 * por instancia, como la sonda de la IA.
 */

export interface ChannelHealth {
  red: Red;
  nombre: string;
  fuente: "hub" | "oauth" | null;
  ok: boolean;
  ms: number;
  motivo?: string;
}

const REDES: Red[] = ["facebook", "instagram", "tiktok", "youtube"];

let cache: { at: number; data: { checkedAt: string; canales: ChannelHealth[] } } | null = null;

async function fetchConTimeout(url: string, init: RequestInit, ms = 6000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

async function probar(red: Red, token: string, externalId: string | null): Promise<{ ok: boolean; motivo?: string }> {
  try {
    if (red === "facebook" || red === "instagram") {
      const url = externalId
        ? `https://graph.facebook.com/v21.0/${externalId}?fields=id,name&access_token=${encodeURIComponent(token)}`
        : `https://graph.facebook.com/v21.0/me?fields=id&access_token=${encodeURIComponent(token)}`;
      const res = await fetchConTimeout(url, {});
      const json = (await res.json()) as { id?: string; error?: { message?: string } };
      if (json.error) return { ok: false, motivo: json.error.message?.slice(0, 140) ?? "Meta rechazo el token" };
      return json.id ? { ok: true } : { ok: false, motivo: "Meta no devolvio la cuenta" };
    }
    if (red === "youtube") {
      const res = await fetchConTimeout("https://www.googleapis.com/youtube/v3/channels?part=id&mine=true", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = (await res.json()) as { items?: unknown[]; error?: { message?: string } };
      if (!res.ok || json.error) return { ok: false, motivo: json.error?.message?.slice(0, 140) ?? `YouTube respondio ${res.status}` };
      return json.items ? { ok: true } : { ok: false, motivo: "YouTube no devolvio el canal" };
    }
    // tiktok
    const res = await fetchConTimeout("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = (await res.json()) as { data?: { user?: unknown }; error?: { message?: string } };
    if (json.error?.message && json.error.message !== "ok") {
      return { ok: false, motivo: json.error.message.slice(0, 140) };
    }
    return json.data?.user ? { ok: true } : { ok: false, motivo: "TikTok no devolvio la cuenta" };
  } catch {
    return { ok: false, motivo: "la red no respondio a la sonda" };
  }
}

export async function probeNetworkHealth(): Promise<{ checkedAt: string; canales: ChannelHealth[] }> {
  if (cache && Date.now() - cache.at < 60_000) return cache.data;
  const checkedAt = new Date().toISOString();
  const [hub, oficiales] = await Promise.all([
    listHubChannels().catch(() => []),
    listOfficialOAuthChannels().catch(() => []),
  ]);
  const canales: ChannelHealth[] = [];
  for (const red of REDES) {
    const t0 = Date.now();
    const hubCanal = hub.find((c) => c.red === red && c.activo);
    if (hubCanal) {
      const token = await getFreshHubToken(hubCanal).catch(() => null);
      if (!token) {
        canales.push({ red, nombre: hubCanal.nombre, fuente: "hub", ok: false, ms: Date.now() - t0, motivo: "sin token disponible: vencido y sin refresco" });
        continue;
      }
      const r = await probar(red, token, hubCanal.externalAccountId ?? null);
      canales.push({ red, nombre: hubCanal.nombre, fuente: "hub", ok: r.ok, ms: Date.now() - t0, motivo: r.motivo });
      continue;
    }
    const oficial = oficiales.find((c) => c.red === red);
    if (oficial) {
      const acc = await getFreshOAuthAccount(oficial.userId, red).catch(() => null);
      const token = (acc as { accessToken?: string } | null)?.accessToken ?? null;
      if (!token) {
        canales.push({ red, nombre: oficial.nombre, fuente: "oauth", ok: false, ms: Date.now() - t0, motivo: "sin token disponible: vencido y sin refresco" });
        continue;
      }
      const r = await probar(red, token, null);
      canales.push({ red, nombre: oficial.nombre, fuente: "oauth", ok: r.ok, ms: Date.now() - t0, motivo: r.motivo });
      continue;
    }
    canales.push({ red, nombre: "sin canal", fuente: null, ok: false, ms: 0, motivo: "no hay canal activo ni cuenta oficial conectada" });
  }
  const data = { checkedAt, canales };
  cache = { at: Date.now(), data };
  return data;
}
