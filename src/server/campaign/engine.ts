import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { isRealAIEnabled } from "@/server/config";
import { listHubChannels, type DbHubChannel } from "@/server/red/channels";
import { publishForUser } from "@/server/publish/service";
import { generateHubPostOpenAI } from "@/server/ai/openai";
import { redAcceptsMedia } from "@/lib/red/limits";
import {
  buildAiTema,
  buildTemplateCopy,
  invitationSuffix,
  nicheNombre,
} from "@/server/operator/engine";
import type { NichoKey } from "@/services/import/inferNiche";
import type { Red } from "@/lib/mock/types";

/**
 * [CAMPAÑA INTERNA DE PUBLIVENDE — 2026-11-28]
 *
 * El área de crecimiento DE LA CASA que Luis pidió: programar VARIAS
 * publicaciones propias (no de clientes) desde un solo lugar, con la IA
 * escribiendo cada post (gancho + hashtags del nicho), su nivel de
 * compartida (local | estatal | nacional | global), su alcance potencial
 * estimado MOSTRADO (banco de comunidades del nicho a ese nivel, misma
 * fórmula del Cerebro: 15%–35% de los miembros) y la cola visible de lo
 * que saldrá en las cuentas oficiales.
 *
 * Cableado (leído del código vigente, sin piezas nuevas de infraestructura):
 * - Los posts nacen con publishForUser(programar) → estado «programado» +
 *   fechaProgramada; el cron publish-scheduled que ya existe los publica
 *   solos a su hora en las cuentas oficiales (redesDestino).
 * - Dueño = el primer usuario isAdmin (la cuenta de la casa), igual que el
 *   Operador IA; los posts del Operador y de la Campaña conviven en la
 *   misma cola porque ambos son posts de la casa en la misma tabla.
 * - Marca propia en schedule_meta: { campana: {...} } (la del Operador es
 *   { operador: {...} }); la cola filtra por cualquiera de las dos marcas.
 * - Contenido: generateHubPostOpenAI + invitación de la casa; si la IA no
 *   está o falla, plantilla por nicho (buildTemplateCopy del Operador) y
 *   la fuente se declara «reglas», nunca «ia».
 * - Alcance honesto: el estimado es el POTENCIAL del banco de comunidades
 *   del nicho a ese nivel (suma de miembros × 0.15–0.35), no vistas
 *   garantizadas; la UI lo etiqueta «alcance potencial estimado».
 */

export type NivelAlcance = "local" | "estatal" | "nacional" | "global";
export const NIVELES_ALCANCE: NivelAlcance[] = ["local", "estatal", "nacional", "global"];

/** Enfoques que rotan entre los posts de una campaña para no repetir forma. */
const PILARES = [
  "consejo práctico y accionable",
  "pregunta directa a la audiencia que invite a comentar",
  "dato útil o tendencia del giro",
  "error común del giro y cómo evitarlo",
  "invitación a guardar y compartir el post",
] as const;

export function pillarForIndex(index: number): string {
  return PILARES[index % PILARES.length];
}

interface CommunityLike {
  nicheId: string;
  tipoAlcance: string;
  estado: string;
  ciudad: string | null;
  miembrosEstimados: number;
}

function norm(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

/**
 * Comunidades del banco que cuentan para un nivel de compartida. Función
 * pura. Regla por nivel (con ampliación declarada si el nivel exacto no
 * tiene comunidades: se sube un escalón, nunca se inventa el número):
 * - local: las de la ciudad del admin; si no hay, las de su estado; si no
 *   hay, las marcadas tipoAlcance «local».
 * - estatal: las del estado del admin; si no hay, las «estatal».
 * - nacional: todas las del país (el banco es de México).
 * - global: todas.
 */
export function filterCommunitiesByNivel<T extends CommunityLike>(
  communities: T[],
  nivel: NivelAlcance,
  ciudad: string,
  estado: string,
): T[] {
  if (nivel === "nacional" || nivel === "global") return communities;
  if (nivel === "estatal") {
    const byEstado = communities.filter((c) => norm(c.estado) !== "" && norm(c.estado) === norm(estado));
    if (byEstado.length) return byEstado;
    return communities.filter((c) => c.tipoAlcance === "estatal");
  }
  // local
  const byCiudad = communities.filter((c) => norm(c.ciudad) !== "" && norm(c.ciudad) === norm(ciudad));
  if (byCiudad.length) return byCiudad;
  const byEstado = communities.filter((c) => norm(c.estado) !== "" && norm(c.estado) === norm(estado));
  if (byEstado.length) return byEstado;
  return communities.filter((c) => c.tipoAlcance === "local");
}

/** Alcance potencial estimado: misma fórmula del Cerebro (15%–35%). Pura. */
export function estimateReach(communities: Array<{ miembrosEstimados: number }>): {
  totalMiembros: number;
  comunidades: number;
  min: number;
  max: number;
} {
  const totalMiembros = communities.reduce((acc, c) => acc + (c.miembrosEstimados || 0), 0);
  return {
    totalMiembros,
    comunidades: communities.length,
    min: Math.round(totalMiembros * 0.15),
    max: Math.round(totalMiembros * 0.35),
  };
}

async function resolveHouseOwner(): Promise<{ id: string; ciudad: string } | null> {
  const rows = await getDb()
    .select({ id: schema.users.id, ciudad: schema.users.ciudad })
    .from(schema.users)
    .where(eq(schema.users.isAdmin, true))
    .orderBy(schema.users.fechaRegistro)
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, ciudad: row.ciudad ?? "" };
}

/** Estimación de alcance para un nicho y nivel, con la geografía del admin. */
export async function previewCampaignReach(input: {
  nicho: NichoKey;
  nivel: NivelAlcance;
  ciudad: string;
  estado: string;
}): Promise<{ min: number; max: number; totalMiembros: number; comunidades: number }> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.brainCommunities)
    .where(eq(schema.brainCommunities.activo, true));
  const delNicho = input.nicho === "general" ? rows : rows.filter((r) => r.nicheId === input.nicho);
  const filtradas = filterCommunitiesByNivel(delNicho, input.nivel, input.ciudad, input.estado);
  return estimateReach(filtradas);
}

export interface CampaignChannel {
  red: Red;
  nombre: string;
  aceptaTexto: boolean;
  aceptaImagen: boolean;
}

/** Cuentas oficiales activas y conectadas, una por red (la primera). */
export async function getCampaignChannels(): Promise<CampaignChannel[]> {
  const channels = await listHubChannels();
  const activas = channels.filter((c) => c.activo && c.estadoConexion === "conectada");
  const seen = new Set<string>();
  const out: CampaignChannel[] = [];
  for (const c of activas) {
    if (seen.has(c.red)) continue;
    seen.add(c.red);
    out.push({
      red: c.red as Red,
      nombre: c.nombre,
      aceptaTexto: redAcceptsMedia(c.red, "texto"),
      aceptaImagen: redAcceptsMedia(c.red, "imagen"),
    });
  }
  return out;
}

export interface CreateCampaignInput {
  nicho: NichoKey;
  tema?: string;
  nivel: NivelAlcance;
  redes: Red[];
  imagenUrl?: string;
  /** Fechas ISO ya calculadas por el cliente (hora local de quien programa). */
  fechas: string[];
  ciudad: string;
  estado: string;
}

export interface CreateCampaignResult {
  ok: true;
  creados: number;
  alcance: { min: number; max: number; totalMiembros: number; comunidades: number };
  detalle: Array<{ fechaProgramada: string; fuente: "ia" | "reglas"; copy: string }>;
  fallos: Array<{ fechaProgramada: string; motivo: string }>;
}

/** Crea la campaña: un post programado por fecha, generado por IA o plantilla. */
export async function createCampaign(
  input: CreateCampaignInput,
): Promise<CreateCampaignResult | { ok: false; error: string }> {
  const owner = await resolveHouseOwner();
  if (!owner) return { ok: false, error: "No hay usuario super admin registrado: las cuentas oficiales no tienen dueño" };

  const channels = await getCampaignChannels();
  const byRed = new Map(channels.map((c) => [c.red, c]));
  const tipo: "texto" | "imagen" = input.imagenUrl ? "imagen" : "texto";

  const redesValidas: Red[] = [];
  for (const red of input.redes) {
    const channel = byRed.get(red);
    if (!channel) continue;
    if (tipo === "texto" && !channel.aceptaTexto) continue;
    if (tipo === "imagen" && !channel.aceptaImagen) continue;
    redesValidas.push(red);
  }
  if (!redesValidas.length) {
    return {
      ok: false,
      error:
        tipo === "texto"
          ? "Ninguna red elegida acepta publicaciones de texto (hoy solo Facebook). Agrega una imagen para Instagram o elige Facebook."
          : "Ninguna red elegida acepta imagen entre las cuentas oficiales conectadas.",
    };
  }

  const alcance = await previewCampaignReach({
    nicho: input.nicho,
    nivel: input.nivel,
    ciudad: input.ciudad || owner.ciudad,
    estado: input.estado || "",
  });

  const cuentaPrincipal = byRed.get(redesValidas[0])?.nombre ?? "PubliVende";
  const iaActiva = isRealAIEnabled();
  const detalle: CreateCampaignResult["detalle"] = [];
  const fallos: CreateCampaignResult["fallos"] = [];

  for (let i = 0; i < input.fechas.length; i++) {
    const fechaIso = input.fechas[i];
    const fecha = new Date(fechaIso);
    const temaBase = input.tema?.trim() || buildAiTema(input.nicho, fecha);
    const tema = `${temaBase} (Enfoque de este post: ${pillarForIndex(i)})`;

    let copy = "";
    let fuente: "ia" | "reglas" = "reglas";
    if (iaActiva) {
      try {
        const aiCopy = await generateHubPostOpenAI({
          cuenta: cuentaPrincipal,
          red: redesValidas[0],
          nichos: [nicheNombre(input.nicho)],
          tema,
        });
        if (aiCopy.trim().length >= 40) {
          copy = `${aiCopy.trim()}\n\n${invitationSuffix(input.nicho)}`;
          fuente = "ia";
        }
      } catch (err) {
        console.error("[campaign] IA falló, se usa plantilla:", err);
      }
    }
    if (!copy) {
      copy = buildTemplateCopy({ nicho: input.nicho, cuenta: cuentaPrincipal, date: fecha });
      fuente = "reglas";
    }

    const res = await publishForUser({
      userId: owner.id,
      post: {
        tipo,
        media_url: input.imagenUrl ?? "",
        copy,
        redes: redesValidas,
        programar: fecha.toISOString(),
        nicho_label: nicheNombre(input.nicho),
        schedule_meta: {
          campana: {
            nicho: input.nicho,
            nivel: input.nivel,
            fuente,
            tema: input.tema?.trim() || undefined,
            alcance_min: alcance.min,
            alcance_max: alcance.max,
            generado_at: new Date().toISOString(),
          },
        },
      },
    });
    if (!res.ok) {
      fallos.push({ fechaProgramada: fechaIso, motivo: res.error ?? "No se pudo programar el post" });
      continue;
    }
    detalle.push({ fechaProgramada: fechaIso, fuente, copy: copy.slice(0, 220) });
  }

  return { ok: true, creados: detalle.length, alcance, detalle, fallos };
}

export interface CampaignQueueEntry {
  id: string;
  origen: "campana" | "operador";
  copy: string;
  redes: string[];
  nicho: string;
  nivel: string | null;
  fuente: string;
  estado: string;
  fechaProgramada: string | null;
  fechaPublicacion: string | null;
  alcanceMin: number | null;
  alcanceMax: number | null;
  error?: string;
}

function toEntry(r: typeof schema.posts.$inferSelect): CampaignQueueEntry {
  const meta = (r.scheduleMeta ?? {}) as {
    campana?: { nicho?: string; nivel?: string; fuente?: string; alcance_min?: number; alcance_max?: number };
    operador?: { nicho?: string; fuente?: string };
    schedule_error?: string;
  };
  const camp = meta.campana;
  const op = meta.operador;
  return {
    id: r.id,
    origen: camp ? "campana" : "operador",
    copy: r.copy.slice(0, 220),
    redes: (r.redesDestino ?? []) as string[],
    nicho: camp?.nicho ?? op?.nicho ?? "general",
    nivel: camp?.nivel ?? null,
    fuente: camp?.fuente ?? op?.fuente ?? "reglas",
    estado: r.estado,
    fechaProgramada: r.fechaProgramada?.toISOString() ?? null,
    fechaPublicacion: r.fechaPublicacion?.toISOString() ?? null,
    alcanceMin: camp?.alcance_min ?? null,
    alcanceMax: camp?.alcance_max ?? null,
    error: meta.schedule_error,
  };
}

/** La cola de la casa: próximos programados (Campaña + Operador) y recientes. */
export async function getCampaignQueue(): Promise<{
  proximos: CampaignQueueEntry[];
  recientes: CampaignQueueEntry[];
}> {
  const owner = await resolveHouseOwner();
  if (!owner) return { proximos: [], recientes: [] };
  const db = getDb();
  const esDeLaCasa = sql`(${schema.posts.scheduleMeta} -> 'campana') IS NOT NULL OR (${schema.posts.scheduleMeta} -> 'operador') IS NOT NULL`;

  const proximosRows = await db
    .select()
    .from(schema.posts)
    .where(and(eq(schema.posts.userId, owner.id), esDeLaCasa, eq(schema.posts.estado, "programado")))
    .orderBy(asc(schema.posts.fechaProgramada))
    .limit(40);

  const recientesRows = await db
    .select()
    .from(schema.posts)
    .where(
      and(
        eq(schema.posts.userId, owner.id),
        esDeLaCasa,
        inArray(schema.posts.estado, ["publicado", "error"]),
      ),
    )
    .orderBy(desc(schema.posts.fechaPublicacion))
    .limit(15);

  return { proximos: proximosRows.map(toEntry), recientes: recientesRows.map(toEntry) };
}

/** Cancela un post programado de la casa: vuelve a borrador y pierde su fecha. */
export async function cancelCampaignPost(
  postId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const owner = await resolveHouseOwner();
  if (!owner) return { ok: false, error: "Sin dueño de la casa" };
  const rows = await getDb()
    .update(schema.posts)
    .set({ estado: "borrador", fechaProgramada: null })
    .where(
      and(
        eq(schema.posts.id, postId),
        eq(schema.posts.userId, owner.id),
        eq(schema.posts.estado, "programado"),
        sql`(${schema.posts.scheduleMeta} -> 'campana') IS NOT NULL OR (${schema.posts.scheduleMeta} -> 'operador') IS NOT NULL`,
      ),
    )
    .returning({ id: schema.posts.id });
  if (!rows.length) return { ok: false, error: "El post no existe, no es de la casa o ya no está programado" };
  return { ok: true };
}
