import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { getSearchConfig } from "@/server/config";

/**
 * [FASE 1 — Descubrimiento real]
 *
 * Motor que descubre grupos y páginas PÚBLICOS de Facebook por nicho usando
 * un proveedor de búsqueda web (SerpApi/Google o Brave): los índices web sí
 * conocen los grupos y páginas públicos que Facebook no deja raspar directo.
 *
 * Reglas de honestidad del motor:
 * - Sin proveedor configurado NO se escribe nada y se reporta el error.
 * - Solo se guarda lo que el índice devolvió: nombre del resultado, URL
 *   canónica y, SOLO si el texto del resultado lo dice, el conteo de
 *   miembros/seguidores observado. Sin conteo visible, miembros = 0
 *   (cero = "sin dato observado", nunca una cifra inventada).
 * - Cada fila guarda fuente, fecha de verificación y URL de evidencia.
 * - Las filas del catálogo sembrado a mano quedan marcadas
 *   "catalogo_sin_verificar" y este motor nunca las promueve: solo crea o
 *   actualiza filas con URL real observada.
 */

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

const RESERVED_SEGMENTS = new Set([
  "groups", "pages", "watch", "reel", "reels", "posts", "photos", "videos",
  "marketplace", "events", "share", "stories", "gaming", "help", "login",
  "profile.php", "permalink.php", "photo.php", "watch.php", "sharer",
]);

/** Extrae el conteo de miembros/seguidores SOLO si el texto lo declara. */
export function parseObservedCount(text: string): number | null {
  const m = text.match(
    /(\d+(?:[.,]\d+)?)\s*(millones|mil|k|m)?\s*(?:de\s+)?(miembros|seguidores|integrantes|members|followers)/i,
  );
  if (!m) return null;
  let n = parseFloat(m[1].replace(",", "."));
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] ?? "").toLowerCase();
  if (unit === "mil" || unit === "k") n *= 1_000;
  else if (unit === "m" || unit === "millones") n *= 1_000_000;
  return Math.round(n);
}

/** Clasifica una URL de Facebook como grupo o página y la canonicaliza. */
export function classifyFacebookUrl(
  rawUrl: string,
): { plataforma: "facebook_group" | "facebook_page"; url: string } | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!/(^|\.)facebook\.com$/i.test(u.hostname)) return null;
  const parts = u.pathname.split("/").filter(Boolean);

  if (parts[0] === "groups" && parts[1]) {
    return { plataforma: "facebook_group", url: `https://www.facebook.com/groups/${parts[1]}` };
  }
  if (parts[0] === "profile.php" && u.searchParams.get("id")) {
    return {
      plataforma: "facebook_page",
      url: `https://www.facebook.com/profile.php?id=${u.searchParams.get("id")}`,
    };
  }
  if (parts[0] && !RESERVED_SEGMENTS.has(parts[0].toLowerCase())) {
    return { plataforma: "facebook_page", url: `https://www.facebook.com/${parts[0]}` };
  }
  return null;
}

export function cleanResultName(title: string): string {
  return title
    .replace(/\s*[|\-–—]\s*Facebook.*$/i, "")
    .replace(/\s*\(\d+\)\s*$/, "")
    .trim()
    .slice(0, 160);
}

async function searchSerpApi(apiKey: string, query: string): Promise<SearchHit[]> {
  const url =
    `https://serpapi.com/search.json?engine=google&num=10&q=${encodeURIComponent(query)}` +
    `&api_key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`SerpApi respondió ${res.status}`);
  const json = (await res.json()) as {
    organic_results?: Array<{ title?: string; link?: string; snippet?: string }>;
  };
  return (json.organic_results ?? [])
    .filter((r) => r.link)
    .map((r) => ({ title: r.title ?? "", url: r.link as string, snippet: r.snippet ?? "" }));
}

async function searchBrave(apiKey: string, query: string): Promise<SearchHit[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?count=10&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
  });
  if (!res.ok) throw new Error(`Brave Search respondió ${res.status}`);
  const json = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (json.web?.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({ title: r.title ?? "", url: r.url as string, snippet: r.description ?? "" }));
}

export function buildQueries(niche: { nombre: string; keywords: string[] }): string[] {
  const terms = [niche.nombre.split(",")[0].trim(), ...niche.keywords.slice(0, 2)].filter(Boolean);
  const queries: string[] = [];
  for (const t of terms) {
    queries.push(`site:facebook.com/groups ${t}`);
    queries.push(`site:facebook.com ${t}`);
  }
  return [...new Set(queries)].slice(0, 6);
}

export interface DiscoverySummary {
  ok: true;
  provider: string;
  consultas: number;
  consultasFallidas: number;
  errorProveedor?: string;
  hallazgos: number;
  nuevos: number;
  actualizados: number;
  porNicho: Record<string, number>;
}

/**
 * [INDICE HONESTO — 2026-12-10] El presupuesto de la pasada lleva
 * tambien la salud del indice: cuantas consultas FALLARON y la
 * causa de la ultima. Antes cada fallo se tragaba en silencio y
 * una busqueda muerta se leia igual que un mercado vacio: el
 * 2026-12-08 la llave equivocada de Brave dejo 10 dias de ceros
 * y 8 nichos condenados con veredictos falsos. Ahora el fallo
 * viaja hasta el panel y hasta la exploracion, que sin respuesta
 * del indice NO juzga.
 */
export interface PresupuestoBusqueda {
  usadas: number;
  max: number;
  fallidas: number;
  ultimoError?: string;
}

export interface ComunidadHallada {
  plataforma: string;
  nombre: string;
  miembros: number | null;
  evidencia: string;
}

type SearchCfg = { provider: "serpapi" | "brave"; apiKey: string };

/**
 * La busqueda de UN nicho contra el indice web: arma sus consultas,
 * clasifica las URLs de Facebook y junta las comunidades unicas con
 * su conteo observado. Compartida por el refresco semanal y por la
 * exploracion de nichos nuevos (explorar.ts): un solo mecanismo de
 * scraping para todo el mapa. El presupuesto de consultas se lleva
 * en el objeto compartido para no pasarse del tope de la pasada.
 */
export async function buscarComunidades(
  niche: { nombre: string; keywords: string[] },
  cfg: SearchCfg,
  presupuesto: PresupuestoBusqueda,
): Promise<Map<string, ComunidadHallada>> {
  const search = cfg.provider === "serpapi" ? searchSerpApi : searchBrave;
  const candidates = new Map<string, ComunidadHallada>();
  for (const q of buildQueries(niche)) {
    if (presupuesto.usadas >= presupuesto.max) break;
    presupuesto.usadas++;
    let hits: SearchHit[] = [];
    try {
      hits = await search(cfg.apiKey, q);
    } catch (e) {
      // Un fallo de consulta no detiene la pasada ni inventa datos,
      // pero ya NO se traga: queda contado y con su causa en el
      // presupuesto, para que el resumen lo declare.
      presupuesto.fallidas++;
      presupuesto.ultimoError =
        e instanceof Error ? e.message.slice(0, 120) : "Error de busqueda desconocido";
      continue;
    }
    for (const hit of hits) {
      const cls = classifyFacebookUrl(hit.url);
      if (!cls) continue;
      const count = parseObservedCount(`${hit.title} ${hit.snippet}`);
      const prev = candidates.get(cls.url);
      candidates.set(cls.url, {
        plataforma: cls.plataforma,
        nombre: cleanResultName(hit.title) || prev?.nombre || cls.url,
        miembros: count ?? prev?.miembros ?? null,
        evidencia: hit.url,
      });
    }
  }
  return candidates;
}

/**
 * Guarda las comunidades halladas de un nicho con su procedencia:
 * fuente, fecha de verificacion y URL de evidencia. Lo observado
 * manda; jamas se inventa un conteo (sin conteo visible, 0).
 */
export async function guardarComunidades(
  nicheId: string,
  candidates: Map<string, ComunidadHallada>,
  cfg: SearchCfg,
  now: Date,
): Promise<{ nuevos: number; actualizados: number }> {
  const db = getDb();
  let nuevos = 0;
  let actualizados = 0;
  for (const [url, c] of candidates) {
    const existing = await db
      .select()
      .from(schema.brainCommunities)
      .where(eq(schema.brainCommunities.url, url));
    const row = existing[0];
    if (row) {
      await db
        .update(schema.brainCommunities)
        .set({
          fuente: cfg.provider,
          verificadoEn: now,
          evidenciaUrl: c.evidencia,
          estadoProspecto: row.estadoProspecto === "catalogo_sin_verificar" ? "descubierto" : row.estadoProspecto,
          ...(c.miembros != null ? { miembrosEstimados: c.miembros } : {}),
        })
        .where(eq(schema.brainCommunities.id, row.id));
      actualizados++;
    } else {
      await db.insert(schema.brainCommunities).values({
        nicheId,
        plataforma: c.plataforma,
        nombre: c.nombre,
        url,
        miembrosEstimados: c.miembros ?? 0, // 0 = sin conteo observado, jamas inventado
        nivelInteraccion: "media",
        tipoAlcance: "nacional",
        fuente: cfg.provider,
        estadoProspecto: "descubierto",
        verificadoEn: now,
        evidenciaUrl: c.evidencia,
      });
      nuevos++;
    }
  }
  return { nuevos, actualizados };
}

export async function runDiscovery(opts?: {
  nicheIds?: string[];
  maxQueries?: number;
}): Promise<DiscoverySummary | { ok: false; error: string }> {
  const cfg = getSearchConfig();
  if (!cfg) {
    return {
      ok: false,
      error:
        "Sin proveedor de búsqueda configurado. Define SERPAPI_API_KEY o BRAVE_SEARCH_API_KEY en Vercel para activar el descubrimiento real.",
    };
  }
  const db = getDb();
  const niches = await db
    .select()
    .from(schema.marketNiches)
    .where(eq(schema.marketNiches.activo, true));
  const target = opts?.nicheIds?.length
    ? niches.filter((n) => opts.nicheIds?.includes(n.id))
    : niches;

  const presupuesto: PresupuestoBusqueda = { usadas: 0, max: opts?.maxQueries ?? 30, fallidas: 0 };
  let nuevos = 0;
  let actualizados = 0;
  const porNicho: Record<string, number> = {};
  const now = new Date();

  for (const niche of target) {
    const candidates = await buscarComunidades(niche, cfg, presupuesto);
    porNicho[niche.id] = candidates.size;
    const g = await guardarComunidades(niche.id, candidates, cfg, now);
    nuevos += g.nuevos;
    actualizados += g.actualizados;
  }

  return {
    ok: true,
    provider: cfg.provider,
    consultas: presupuesto.usadas,
    consultasFallidas: presupuesto.fallidas,
    ...(presupuesto.fallidas > 0 ? { errorProveedor: presupuesto.ultimoError } : {}),
    hallazgos: Object.values(porNicho).reduce((a, b) => a + b, 0),
    nuevos,
    actualizados,
    porNicho,
  };
}
