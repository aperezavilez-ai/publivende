import { lookup } from "node:dns/promises";
import net from "node:net";

// [CENTINELA FASE 2 — SSRF, 2026-12-10] Politica UNICA de egreso
// para todo fetch del servidor hacia URLs que vienen del usuario
// o de paginas de terceros (proxy de medios, descarga remota,
// scrapers de links). Sin esta politica, una URL armada podia
// hacer que el servidor llamara a direcciones internas
// (metadata de la nube, loopback, red privada) y devolviera
// la respuesta. Reglas:
//  - Solo http/https; nada de hosts internos ni IPs privadas,
//    loopback, link-local (metadata), multicast o reservadas.
//  - Si es dominio, se resuelve el DNS y se revisa CADA IP.
//  - Las redirecciones se siguen A MANO (maximo 5) y cada salto
//    pasa por la misma validacion, DNS incluido.
//  - Topes de tamano (25 MB por defecto) y de tiempo (20 s).

const MAX_REDIRECTS = 5;

function ipEsPrivadaOInterna(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const partes = ip.split(".").map(Number);
    const a = partes[0];
    const b = partes[1];
    if (a === 10) return true; // 10.0.0.0/8 privada
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 privada
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 privada
    if (a === 127) return true; // loopback
    if (a === 169 && b === 254) return true; // link-local (metadata)
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // multicast y reservado
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    if (low === "::1" || low === "::") return true; // loopback / sin especificar
    if (/^fe[89ab]/.test(low)) return true; // fe80::/10 link-local
    if (low.startsWith("fc") || low.startsWith("fd")) return true; // fc00::/7 unica local
    const mapeada = low.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapeada) return ipEsPrivadaOInterna(mapeada[1]);
    return false;
  }
  return true; // no es una IP reconocible: se trata como interna
}

export async function urlEgresoPermitida(
  raw: string,
): Promise<{ ok: true; url: URL } | { ok: false; motivo: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, motivo: "URL invalida" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, motivo: "Protocolo no permitido" };
  }
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan")
  ) {
    return { ok: false, motivo: "Host interno no permitido" };
  }
  if (net.isIP(host)) {
    return ipEsPrivadaOInterna(host)
      ? { ok: false, motivo: "IP interna o reservada no permitida" }
      : { ok: true, url };
  }
  let registros: { address: string }[];
  try {
    registros = await lookup(host, { all: true, verbatim: true });
  } catch {
    return { ok: false, motivo: "El dominio no resuelve" };
  }
  if (!registros.length) return { ok: false, motivo: "El dominio no resuelve" };
  for (const r of registros) {
    if (ipEsPrivadaOInterna(r.address)) {
      return { ok: false, motivo: "El dominio apunta a una IP interna" };
    }
  }
  return { ok: true, url };
}

export interface FetchEgresoOpts {
  headers?: Record<string, string>;
  maxBytes?: number;
  timeoutMs?: number;
  method?: string;
}

export type FetchEgresoResult =
  | { ok: true; status: number; contentType: string; buffer: Buffer; finalUrl: string }
  | { ok: false; motivo: string };

export async function fetchEgreso(rawUrl: string, opts: FetchEgresoOpts = {}): Promise<FetchEgresoResult> {
  const maxBytes = opts.maxBytes ?? 25 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  let actual = rawUrl;

  for (let salto = 0; salto <= MAX_REDIRECTS; salto++) {
    const permiso = await urlEgresoPermitida(actual);
    if (!permiso.ok) return permiso;

    const ctrl = new AbortController();
    const temporizador = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(permiso.url, {
        method: opts.method ?? "GET",
        headers: opts.headers,
        redirect: "manual",
        signal: ctrl.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return { ok: false, motivo: "Redireccion sin destino" };
        if (salto === MAX_REDIRECTS) return { ok: false, motivo: "Demasiadas redirecciones" };
        actual = new URL(loc, permiso.url).toString();
        continue;
      }
      if (!res.ok) return { ok: false, motivo: `HTTP ${res.status}` };

      const declarado = Number(res.headers.get("content-length") ?? 0);
      if (declarado > maxBytes) return { ok: false, motivo: "Respuesta demasiado grande" };
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length > maxBytes) return { ok: false, motivo: "Respuesta demasiado grande" };

      return {
        ok: true,
        status: res.status,
        contentType: res.headers.get("content-type")?.split(";")[0]?.trim() ?? "",
        buffer,
        finalUrl: permiso.url.toString(),
      };
    } catch {
      return { ok: false, motivo: "Error de red o tiempo agotado" };
    } finally {
      clearTimeout(temporizador);
    }
  }
  return { ok: false, motivo: "Demasiadas redirecciones" };
}
