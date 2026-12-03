import { desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { DbUser, OrdenServicioEstado } from "@/server/db/schema";
import { servicioPorId } from "@/lib/servicios-casa";

/**
 * [CASA PRODUCTORA — ORDENES DE SERVICIO, 2026-12-03]
 * El cliente solicita un servicio del catalogo de la casa y sigue su
 * orden en su panel; la casa (admin) ve todas las ordenes, acuerda el
 * precio, mueve el estado y registra la entrega. La produccion ocurre
 * fuera de esta capa (motor propio o herramientas de la casa): aqui
 * vive la venta y el seguimiento, que es lo que el cliente ve.
 */

export interface OrdenVista {
  id: string;
  servicio: string;
  nombreServicio: string;
  estado: OrdenServicioEstado;
  notas: string;
  entrega: string;
  precioAcordado: number | null;
  creada: string;
  dueno?: string;
  mio: boolean;
}

function vista(
  o: typeof schema.ordenesServicio.$inferSelect,
  user: DbUser,
  duenos?: Map<string, string>,
): OrdenVista {
  return {
    id: o.id,
    servicio: o.servicio,
    nombreServicio: servicioPorId(o.servicio)?.nombre ?? o.servicio,
    estado: o.estado,
    notas: o.notas,
    entrega: o.entrega,
    precioAcordado: o.precioAcordado ?? null,
    creada: new Date(o.createdAt).toISOString(),
    dueno: duenos?.get(o.userId),
    mio: o.userId === user.id,
  };
}

export async function crearOrdenServicio(
  user: DbUser,
  servicioId: string,
  notas: string,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!servicioPorId(servicioId)) return { ok: false, error: "Ese servicio no está en el catálogo de la casa" };
  const db = getDb();
  const [row] = await db
    .insert(schema.ordenesServicio)
    .values({ userId: user.id, servicio: servicioId, notas: notas.slice(0, 1000) })
    .returning({ id: schema.ordenesServicio.id });
  return { ok: true, id: row.id };
}

export async function listarOrdenes(user: DbUser): Promise<{ mias: OrdenVista[]; deLaCasa: OrdenVista[] | null }> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.ordenesServicio)
    .where(eq(schema.ordenesServicio.userId, user.id))
    .orderBy(desc(schema.ordenesServicio.createdAt))
    .limit(50);
  const mias = rows.map((o) => vista(o, user));

  let deLaCasa: OrdenVista[] | null = null;
  if (user.isAdmin) {
    const todas = await db
      .select()
      .from(schema.ordenesServicio)
      .orderBy(desc(schema.ordenesServicio.createdAt))
      .limit(100);
    const ids = [...new Set(todas.map((o) => o.userId))];
    const duenos = new Map<string, string>();
    for (const id of ids) {
      const [u] = await db
        .select({
          nombre: schema.users.nombre,
          nombreNegocio: schema.users.nombreNegocio,
          email: schema.users.email,
        })
        .from(schema.users)
        .where(eq(schema.users.id, id))
        .limit(1);
      if (u) duenos.set(id, u.nombreNegocio || u.nombre || u.email);
    }
    deLaCasa = todas.map((o) => vista(o, user, duenos));
  }
  return { mias, deLaCasa };
}

const ESTADOS: OrdenServicioEstado[] = ["solicitada", "en_produccion", "entregada", "cancelada"];

export async function actualizarOrden(
  user: DbUser,
  id: string,
  cambios: { estado?: string; entrega?: string; precioAcordado?: number | null },
): Promise<{ ok: boolean; error?: string }> {
  if (!user.isAdmin) return { ok: false, error: "Solo la casa mueve las órdenes" };
  const set: Partial<typeof schema.ordenesServicio.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (cambios.estado !== undefined) {
    if (!ESTADOS.includes(cambios.estado as OrdenServicioEstado)) {
      return { ok: false, error: "Estado no válido" };
    }
    set.estado = cambios.estado as OrdenServicioEstado;
  }
  if (cambios.entrega !== undefined) set.entrega = cambios.entrega.slice(0, 1000);
  if (cambios.precioAcordado !== undefined) {
    set.precioAcordado =
      cambios.precioAcordado === null || Number.isNaN(cambios.precioAcordado)
        ? null
        : Math.max(0, cambios.precioAcordado);
  }
  const db = getDb();
  await db.update(schema.ordenesServicio).set(set).where(eq(schema.ordenesServicio.id, id));
  return { ok: true };
}
