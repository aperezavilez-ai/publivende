import { and, asc, desc, eq, gte } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { DbUser } from "@/server/db/schema";
import type { Red, ScheduleMeta } from "@/lib/mock/types";

/**
 * [TABLERO DE PROGRAMACION — 2026-12-03]
 *
 * La vista de monitoreo que faltaba: todo lo programado y lo que
 * esta por publicarse, en un solo lugar, sin tocar el motor que
 * publica. Lee la tabla posts tal como el programador la deja:
 *
 * - porSalir: estado «programado», en orden de salida. Un post cuya
 *   hora ya paso sigue aqui (el programador lo reintenta con espera
 *   creciente): trae sus reintentos y su proximo intento, para que
 *   un atraso se VEA en vez de esconderse.
 * - publicados: los que salieron en los ultimos 7 dias.
 * - errores: estado «error» con la causa guardada por el propio
 *   programador (schedule_error). Nada se maquilla: si algo murio
 *   tras los reintentos, aqui esta con su motivo.
 *
 * Alcance: cada usuario ve lo suyo; el administrador ve TODO
 * (clientes + la casa) con el nombre del dueno en cada fila.
 * Cancelar sigue siendo del dueno (mio = true en sus filas).
 */

export interface TableroItem {
  id: string;
  mio: boolean;
  dueno: string;
  esCasa: boolean;
  esAuto: boolean;
  estado: string;
  fechaProgramada: string | null;
  fechaPublicacion: string | null;
  copy: string;
  mediaUrl: string;
  redes: Red[];
  nicho: string | null;
  error: string | null;
  reintentos: number;
  proximoIntento: string | null;
}

export interface Tablero {
  esAdmin: boolean;
  porSalir: TableroItem[];
  publicados: TableroItem[];
  errores: TableroItem[];
  generadoAt: string;
}

const LIMITE_POR_SALIR = 100;
const LIMITE_LISTAS = 50;

export async function getTablero(user: DbUser): Promise<Tablero> {
  const db = getDb();
  const esAdmin = !!user.isAdmin;
  const alcance = esAdmin ? undefined : eq(schema.posts.userId, user.id);

  const [porSalirRows, publicadosRows, erroresRows] = await Promise.all([
    db
      .select()
      .from(schema.posts)
      .where(and(eq(schema.posts.estado, "programado"), alcance))
      .orderBy(asc(schema.posts.fechaProgramada))
      .limit(LIMITE_POR_SALIR),
    db
      .select()
      .from(schema.posts)
      .where(
        and(
          eq(schema.posts.estado, "publicado"),
          gte(schema.posts.fechaPublicacion, new Date(Date.now() - 7 * 86_400_000)),
          alcance,
        ),
      )
      .orderBy(desc(schema.posts.fechaPublicacion))
      .limit(LIMITE_LISTAS),
    db
      .select()
      .from(schema.posts)
      .where(and(eq(schema.posts.estado, "error"), alcance))
      .orderBy(desc(schema.posts.createdAt))
      .limit(LIMITE_LISTAS),
  ]);

  // Nombres de dueno (solo importan en la vista de administrador).
  const duenos = new Map<string, string>();
  if (esAdmin) {
    const ids = new Set<string>();
    for (const r of [...porSalirRows, ...publicadosRows, ...erroresRows]) ids.add(r.userId);
    if (ids.size) {
      const us = await db.select().from(schema.users);
      for (const u of us) {
        if (ids.has(u.id)) duenos.set(u.id, u.nombreNegocio || u.nombre || u.email);
      }
    }
  }

  const aItem = (p: (typeof porSalirRows)[number]): TableroItem => {
    const meta = (p.scheduleMeta ?? {}) as ScheduleMeta;
    const esCasa = !!meta.plan?.casa;
    return {
      id: p.id,
      mio: p.userId === user.id,
      dueno: esCasa ? "La Casa (PubliVende)" : (duenos.get(p.userId) ?? (p.userId === user.id ? "Tú" : "Cliente")),
      esCasa,
      esAuto: !!meta.plan?.auto,
      estado: p.estado,
      fechaProgramada: p.fechaProgramada?.toISOString() ?? null,
      fechaPublicacion: p.fechaPublicacion?.toISOString() ?? null,
      copy: p.copy,
      mediaUrl: p.mediaUrl,
      redes: (p.redesDestino ?? []) as Red[],
      nicho: p.nichoLabel ?? meta.plan?.nicho ?? null,
      error: meta.schedule_error ?? null,
      reintentos: meta.reintentos ?? 0,
      proximoIntento: meta.proximo_intento ?? null,
    };
  };

  return {
    esAdmin,
    porSalir: porSalirRows.map(aItem),
    publicados: publicadosRows.map(aItem),
    errores: erroresRows.map(aItem),
    generadoAt: new Date().toISOString(),
  };
}
