import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isProductionMode } from "@/server/config";
import { verifySessionToken } from "@/server/auth/crypto";
import { findUserById } from "@/server/auth/users";
import type { DbUser } from "@/server/db/schema";
import { boostQuota } from "@/server/red/boost";
import { inferNichoFromText } from "@/services/import/inferNiche";
import {
  applyChatMessage,
  bestSchedule,
  cancelPlannedPost,
  emptyDraft,
  getPlannerChannels,
  listPlannedPosts,
  programPlan,
  weekRanges,
  type PlanDraft,
  type PlanFuente,
} from "@/server/planner/engine";

/**
 * [PLAN IA — 2026-11-29] Funciones del chat de planificación semanal.
 * Cualquier usuario con sesión usa el plan para SUS campañas; el modo
 * «casa» (crecer las cuentas oficiales) exige super admin.
 */

async function requireUser(token: string): Promise<DbUser> {
  const session = await verifySessionToken(token);
  if (!session) throw new Error("Sesión inválida");
  const user = await findUserById(session.userId);
  if (!user) throw new Error("Sesión inválida");
  return user;
}

function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : "Error inesperado";
}

const fuenteSchema = z.object({
  tipo: z.enum(["link", "tema", "libre"]),
  url: z.string().optional(),
  titulo: z.string().optional(),
  texto: z.string().optional(),
  imagen: z.string().optional(),
  video: z.string().optional(),
  mediaTipo: z.enum(["imagen", "video", "texto"]).optional(),
  tema: z.string().optional(),
});

const slotSchema = z.object({
  fecha: z.string(),
  copy: z.string(),
  redes: z.array(z.string()),
  fuente: z.enum(["ia", "reglas"]),
});

const weekSchema = z.object({
  semana: z.number(),
  fuente: fuenteSchema.nullable(),
  nicho: z.string(),
  nivel: z.enum(["local", "estatal", "nacional", "global"]),
  alcanceMin: z.number(),
  alcanceMax: z.number(),
  comunidades: z.number(),
  slots: z.array(slotSchema),
  nota: z.string().optional(),
});

const draftSchema = z.object({ semanas: z.array(weekSchema) });

function nichoDefectoDe(user: DbUser) {
  return inferNichoFromText(`${user.nombreNegocio ?? ""} ${user.descripcionNegocio ?? ""}`);
}

export const getPlanPanelFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), tzOffsetMin: z.number() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      const now = new Date();
      const [channels, aprendizaje, programados, quota] = await Promise.all([
        getPlannerChannels(),
        bestSchedule(user.id, data.tzOffsetMin),
        listPlannedPosts(user.id),
        boostQuota(user),
      ]);
      return {
        ok: true as const,
        esAdmin: !!user.isAdmin,
        plan: user.plan ?? "free",
        quota,
        channels,
        aprendizaje: { aprendido: aprendizaje.aprendido, resumen: aprendizaje.resumen },
        programados,
        rangos: weekRanges(now, data.tzOffsetMin).map((r) => ({
          semana: r.semana,
          inicio: r.inicio.toISOString(),
          fin: r.fin.toISOString(),
        })),
      };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const planChatFn = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      mensaje: z.string().min(1).max(2000),
      draft: draftSchema,
      fuenteImportada: fuenteSchema.nullable().optional(),
      tzOffsetMin: z.number(),
      casa: z.boolean(),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      if (data.casa && !user.isAdmin) throw new Error("El modo casa es solo para administradores");
      const [channels, aprendizaje] = await Promise.all([
        getPlannerChannels(),
        bestSchedule(user.id, data.tzOffsetMin),
      ]);
      const result = await applyChatMessage({
        user,
        draft: (data.draft as PlanDraft) ?? emptyDraft(),
        mensaje: data.mensaje,
        fuenteImportada: (data.fuenteImportada as PlanFuente | null) ?? null,
        tzOffsetMin: data.tzOffsetMin,
        now: new Date(),
        casa: data.casa,
        aprendizaje,
        channels,
        nichoDefecto: nichoDefectoDe(user),
      });
      return { ok: true as const, respuesta: result.respuesta, draft: result.draft };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const programPlanFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), draft: draftSchema, casa: z.boolean() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      if (data.casa && !user.isAdmin) throw new Error("El modo casa es solo para administradores");
      const result = await programPlan({
        user,
        draft: data.draft as PlanDraft,
        casa: data.casa,
      });
      const programados = await listPlannedPosts(user.id);
      return { ok: true as const, ...result, programadosLista: programados };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const cancelPlannedPostFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), postId: z.string() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      const result = await cancelPlannedPost(user, data.postId);
      if (!result.ok) return { ok: false as const, error: result.error ?? "No se pudo cancelar" };
      const programados = await listPlannedPosts(user.id);
      return { ok: true as const, programados };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });
