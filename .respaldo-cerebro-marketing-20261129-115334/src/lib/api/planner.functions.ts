import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isProductionMode } from "@/server/config";
import { verifySessionToken } from "@/server/auth/crypto";
import { findUserById } from "@/server/auth/users";
import type { DbUser } from "@/server/db/schema";
import { boostQuota, createBoostRequest } from "@/server/red/boost";
import { publishForUser } from "@/server/publish/service";
import { inferNichoFromText } from "@/services/import/inferNiche";
import {
  applyChatMessage,
  bestSchedule,
  cancelPlannedPost,
  emptyDraft,
  getPlannerChannels,
  listPlannedPosts,
  nicheNombre,
  preparePublishNow,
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
      return {
        ok: true as const,
        respuesta: result.respuesta,
        draft: result.draft,
        publicarAhora: result.publicarAhora ?? null,
      };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

/**
 * [CABINA IA — 2026-11-29] Publicación inmediata pedida en el chat
 * («publícalo ya»): la IA preparó la fuente; aquí se cobra la cuota
 * (boost_request, la misma contabilidad del plan), se publica en las
 * cuentas oficiales y el post queda registrado en el plan del mes.
 */
export const publishNowFn = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      fuente: fuenteSchema,
      tzOffsetMin: z.number(),
      casa: z.boolean(),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      if (data.casa && !user.isAdmin) throw new Error("El modo casa es solo para administradores");
      if (!data.casa) {
        const quota = await boostQuota(user);
        if (quota.limite !== null && quota.usados >= quota.limite) {
          throw new Error(
            "Ya usaste todas las compartidas de tu plan. Recarga saldo o cámbiate de plan en «Mi Plan & Saldo» para seguir publicando.",
          );
        }
      }
      const fuente = data.fuente as PlanFuente;
      const prep = await preparePublishNow({
        user,
        fuente,
        casa: data.casa,
        tzOffsetMin: data.tzOffsetMin,
        now: new Date(),
        nichoDefecto: nichoDefectoDe(user),
      });
      const res = await publishForUser({
        userId: user.id,
        post: {
          tipo: prep.mediaTipo,
          media_url: fuente.video ?? fuente.imagen ?? "",
          copy: prep.copy,
          redes: prep.redes,
          source_url: fuente.url,
          nicho_label: nicheNombre(prep.nicho),
          schedule_meta: {
            plan: {
              semana: prep.semana,
              casa: data.casa,
              nicho: prep.nicho,
              nivel: "nacional",
              fuente_tipo: fuente.tipo,
              fuente_url: fuente.url,
              fuente: prep.copyFuente,
              alcance_min: 0,
              alcance_max: 0,
              generado_at: new Date().toISOString(),
            },
          },
        },
      });
      if (!res.ok) return { ok: false as const, error: res.error ?? "No se pudo publicar" };
      const postId = (res as { post?: { id: string } }).post?.id;
      if (!data.casa) {
        if (!postId) throw new Error("El post se guardó sin id");
        await createBoostRequest(user.id, postId);
      }
      const programados = await listPlannedPosts(user.id);
      return { ok: true as const, postId: postId ?? null, redes: prep.redes, programados };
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
