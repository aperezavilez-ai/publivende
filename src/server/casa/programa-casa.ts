import { and, asc, eq, gte } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { NICHO_CATALOG, type NichoKey } from "@/services/import/inferNiche";
import { buildCopy, asegurarImagen, nicheNombre, type PlanFuente } from "@/server/planner/engine";
import { publishForUser } from "@/server/publish/service";
import type { Red } from "@/lib/mock/types";

/**
 * [FASE 4 — PROGRAMA DE LA CASA, 2026-12-03]
 *
 * El contenido de la casa como SISTEMA, no como una semana armada a
 * mano en la Cabina: un programa perpetuo que se materializa solo.
 *
 * - Un post diario a las 18:00 (America/Mazatlan, UTC-7 fijo: Mexico
 *   ya no cambia la hora) en las cuentas oficiales, rotando los 8
 *   nichos del catalogo — un nicho por dia, el ciclo se repite.
 * - Cada dia, un cron (13:00 UTC) asegura que los proximos 7 dias
 *   existan como posts «programado» con scheduleMeta.plan.auto = true.
 *   El cron de publicaciones de cada minuto los saca a su hora por el
 *   camino de siempre (publishForUser, sin cuota: es la casa).
 * - El tema de cada dia nace del nicho que toca + una palabra del
 *   giro, y se alimenta con la senal de demanda real (patron
 *   last30days): titulares recientes de Brave sobre ese nicho en
 *   Mexico. Si Brave no responde, el tema sale solo del catalogo y
 *   el post lo declara (senal: "sin-senal") — nada se inventa.
 * - La imagen la crea la IA con asegurarImagen (marca + nicho), la
 *   misma via que usa la Cabina. Si un dia no hay imagen, el post
 *   sale solo en Facebook como texto — declarado en el resultado,
 *   jamas fingido.
 * - Idempotente: un dia ya cubierto por un post auto vivo no se
 *   duplica; si el cron se salta un dia, la ventana de 7 dias lo
 *   repone solo.
 */

export const HORA_CASA_LOCAL = 18;
export const DIAS_VENTANA_CASA = 7;
const OFFSET_LOCAL_MS = 7 * 60 * 60 * 1000; // America/Mazatlan = UTC-7 fijo
const REDES_CASA: Red[] = ["facebook", "instagram", "tiktok", "youtube"];

/** Dia local (YYYY-MM-DD en America/Mazatlan) de un instante. */
export function diaLocal(fecha: Date): string {
  return new Date(fecha.getTime() - OFFSET_LOCAL_MS).toISOString().slice(0, 10);
}

/** Suma dias a un dia local YYYY-MM-DD (aritmetica en UTC, sin DST). */
export function sumarDias(dia: string, dias: number): string {
  const [y, m, d] = dia.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + dias * 86_400_000).toISOString().slice(0, 10);
}

/** Instante exacto del post de un dia local: 18:00 Mazatlan = 01:00 UTC del dia siguiente. */
export function fechaSlotCasa(dia: string): Date {
  const [y, m, d] = dia.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, HORA_CASA_LOCAL + 7, 0, 0));
}

/** Numero de dia (epoca) de un dia local, para rotaciones estables. */
export function numeroDia(dia: string): number {
  const [y, m, d] = dia.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** El nicho de un dia local: rotacion pura sobre los 8 del catalogo. */
export function nichoDelDia(dia: string): NichoKey {
  const idx = ((numeroDia(dia) % NICHO_CATALOG.length) + NICHO_CATALOG.length) % NICHO_CATALOG.length;
  return NICHO_CATALOG[idx].id;
}

/** Semana del mes 1-4, como la cuenta el planificador. */
export function semanaDelMes(dia: string): number {
  const d = Number(dia.split("-")[2]);
  return Math.min(4, Math.ceil(d / 7));
}

/**
 * Senal de demanda del nicho (patron last30days con lo que
 * produccion ya tiene: Brave). Devuelve hasta 2 titulares reales
 * recientes; ante cualquier fallo devuelve lista vacia y el tema
 * sale solo del catalogo, declarado.
 */
async function senalDemanda(nicho: NichoKey): Promise<{ titulares: string[]; fuente: "brave" | "sin-senal" }> {
  const apiKey = process.env.BRAVE_SEARCH_API_KEY;
  if (!apiKey) return { titulares: [], fuente: "sin-senal" };
  try {
    const q = `${nicheNombre(nicho)} Mexico negocios tendencias`;
    const url = `https://api.search.brave.com/res/v1/web/search?count=5&freshness=pm&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, {
      headers: { "X-Subscription-Token": apiKey, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { titulares: [], fuente: "sin-senal" };
    const json = (await res.json()) as { web?: { results?: Array<{ title?: string }> } };
    const titulares = (json.web?.results ?? [])
      .map((r) => (r.title ?? "").trim())
      .filter((t) => t.length >= 12)
      .slice(0, 2);
    return titulares.length ? { titulares, fuente: "brave" } : { titulares: [], fuente: "sin-senal" };
  } catch {
    return { titulares: [], fuente: "sin-senal" };
  }
}

/** Tema del dia para un nicho: giro + palabra rotada + senal real si la hay. */
export function temaDelDia(nicho: NichoKey, dia: string, titulares: string[]): string {
  const entry = NICHO_CATALOG.find((n) => n.id === nicho) ?? NICHO_CATALOG[0];
  const palabra = entry.keywords[numeroDia(dia) % entry.keywords.length];
  let tema =
    `Contenido de valor de PubliVende para negocios de ${entry.nombre} en Mexico: ` +
    `un consejo practico y accionable sobre ${palabra}, que le sirva hoy mismo a un negocio de ese giro. ` +
    `Cierra invitando a esos negocios a difundirse con PubliVende.`;
  if (titulares.length) {
    tema +=
      ` Senal de demanda real de estos dias en el giro (titulares recientes, usalos solo como ` +
      `angulo si encajan, sin copiarlos): «${titulares.join("» / «")}».`;
  }
  return tema;
}

export interface ResultadoProgramaCasa {
  ok: boolean;
  admin: string | null;
  creados: Array<{ dia: string; nicho: NichoKey; conImagen: boolean; redes: Red[]; fuente: "ia" | "reglas"; senal: "brave" | "sin-senal" }>;
  yaCubiertos: string[];
  fallos: Array<{ dia: string; motivo: string }>;
  error?: string;
}

/**
 * Asegura la ventana de los proximos 7 dias del programa de la casa.
 * Lo llama el cron diario; tambien es seguro llamarlo a mano: lo que
 * ya existe no se duplica.
 */
export async function asegurarProgramaCasa(ahora: Date = new Date()): Promise<ResultadoProgramaCasa> {
  const db = getDb();
  const resultado: ResultadoProgramaCasa = { ok: false, admin: null, creados: [], yaCubiertos: [], fallos: [] };

  const admins = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.isAdmin, true))
    .orderBy(asc(schema.users.createdAt))
    .limit(1);
  const admin = admins[0];
  if (!admin) return { ...resultado, error: "No hay usuario administrador para la casa" };
  resultado.admin = admin.id;

  // Dias ya cubiertos: posts auto de la casa vivos en la ventana.
  const vivos = await db
    .select()
    .from(schema.posts)
    .where(
      and(
        eq(schema.posts.userId, admin.id),
        eq(schema.posts.estado, "programado"),
        gte(schema.posts.fechaProgramada, new Date(ahora.getTime() - 86_400_000)),
      ),
    );
  const cubiertos = new Set<string>();
  for (const p of vivos) {
    const meta = p.scheduleMeta as { plan?: { casa?: boolean; auto?: boolean } } | null;
    if (meta?.plan?.casa && meta?.plan?.auto && p.fechaProgramada) {
      cubiertos.add(diaLocal(new Date(p.fechaProgramada)));
    }
  }

  const hoy = diaLocal(ahora);
  for (let i = 0; i < DIAS_VENTANA_CASA; i++) {
    const dia = sumarDias(hoy, i);
    const slot = fechaSlotCasa(dia);
    if (slot.getTime() <= ahora.getTime() + 5 * 60_000) continue; // su hora ya paso (o esta encima)
    if (cubiertos.has(dia)) {
      resultado.yaCubiertos.push(dia);
      continue;
    }
    const nicho = nichoDelDia(dia);
    try {
      const senal = await senalDemanda(nicho);
      const tema = temaDelDia(nicho, dia, senal.titulares);
      let fuente: PlanFuente = { tipo: "tema", tema, negocio: "PubliVende" };
      const conImagen = await asegurarImagen({ userId: admin.id, fuente, nicho, casa: true });
      fuente = conImagen.fuente;
      const { copy, fuente: fuenteCopy } = await buildCopy({
        fuente,
        nicho,
        fecha: slot,
        indice: numeroDia(dia) % 3,
        cuenta: "PubliVende",
        negocio: "PubliVende",
        redPrincipal: "facebook",
        casa: true,
      });
      const tieneImagen = !!fuente.imagen;
      const redes = tieneImagen ? REDES_CASA : (["facebook"] as Red[]);
      const res = await publishForUser({
        userId: admin.id,
        post: {
          tipo: tieneImagen ? "imagen" : "texto",
          media_url: fuente.imagen ?? "",
          copy,
          redes,
          programar: slot.toISOString(),
          nicho_label: nicheNombre(nicho),
          schedule_meta: {
            plan: {
              semana: semanaDelMes(dia),
              casa: true,
              nicho,
              nivel: "nacional",
              fuente_tipo: "tema",
              fuente: fuenteCopy,
              alcance_min: 0,
              alcance_max: 0,
              generado_at: new Date().toISOString(),
              auto: true,
              senal: senal.fuente,
            },
          },
        },
      });
      if (!res.ok) {
        resultado.fallos.push({ dia, motivo: res.error ?? "publishForUser no acepto el post" });
        continue;
      }
      resultado.creados.push({ dia, nicho, conImagen: tieneImagen, redes, fuente: fuenteCopy, senal: senal.fuente });
    } catch (err) {
      resultado.fallos.push({ dia, motivo: err instanceof Error ? err.message : "Error inesperado" });
    }
  }

  resultado.ok = resultado.fallos.length === 0;
  return resultado;
}
