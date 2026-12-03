import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isProductionMode } from "@/server/config";
import { verifySessionToken } from "@/server/auth/crypto";
import { findUserById } from "@/server/auth/users";
import type { DbUser } from "@/server/db/schema";
import { actualizarOrden, crearOrdenServicio, listarOrdenes } from "@/server/servicios/ordenes";

/**
 * [CASA PRODUCTORA — FUNCIONES DE SERVICIOS, 2026-12-03]
 * Solicitar un servicio del catalogo, ver las ordenes propias y (solo
 * la casa) administrar las ordenes de todos los clientes.
 */

async function requireUser(token: string): Promise<DbUser> {
  const session = await verifySessionToken(token);
  if (!session) throw new Error("Sesión inválida");
  const user = await findUserById(session.userId);
  if (!user) throw new Error("Sesión inválida");
  return user;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Error inesperado";
}

export const solicitarServicioFn = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      servicio: z.string().min(1).max(64),
      notas: z.string().max(1000).optional(),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      const res = await crearOrdenServicio(user, data.servicio, data.notas ?? "");
      return res.ok ? { ok: true as const, id: res.id } : { ok: false as const, error: res.error };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const misOrdenesFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      const ordenes = await listarOrdenes(user);
      return { ok: true as const, esAdmin: !!user.isAdmin, ordenes };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const actualizarOrdenFn = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      id: z.string().min(1),
      estado: z.string().max(32).optional(),
      entrega: z.string().max(1000).optional(),
      precioAcordado: z.number().nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      const res = await actualizarOrden(user, data.id, {
        estado: data.estado,
        entrega: data.entrega,
        precioAcordado: data.precioAcordado,
      });
      return res.ok ? { ok: true as const } : { ok: false as const, error: res.error ?? "No se pudo actualizar" };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });
