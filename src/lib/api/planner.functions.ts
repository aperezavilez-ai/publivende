import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isProductionMode, isRealAIEnabled } from "@/server/config";
import { generateMarketingBrainReplyOpenAI } from "@/server/ai/openai";
import { probeAiHealth, probeImageHealth } from "@/server/ai/health";
import { crearSubidaFirmada, stageDataUrlMedia } from "@/server/publish/host-media";
import { verifySessionToken } from "@/server/auth/crypto";
import { findUserById } from "@/server/auth/users";
import type { DbUser } from "@/server/db/schema";
import { boostQuota, createBoostRequest } from "@/server/red/boost";
import { getAprendizajeContenido } from "@/server/brain/aprendizaje-contenido";
import { getTablero } from "@/server/planner/tablero";
import { publishForUser } from "@/server/publish/service";
import { inferNichoFromText } from "@/services/import/inferNiche";
import {
  aplicarNivel,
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
  getAlcanceRealRed,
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
  negocio: z.string().optional(),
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
  detecto: z.string().optional(),
  redesElegidas: z.array(z.string()).optional(),
});

const propuestaSchema = z.object({
  fuente: fuenteSchema,
  semana: z.number(),
  publicarAhora: z.boolean(),
  semanaPlan: weekSchema,
  dias: z.array(z.number()),
  hora: z.number(),
  origenHorario: z.enum(["historial", "plantilla", "tuyo"]),
  redesElegidas: z.array(z.string()).optional(),
  nivel: z.enum(["local", "estatal", "nacional", "global"]),
});

const draftSchema = z.object({
  semanas: z.array(weekSchema),
  propuesta: propuestaSchema.nullable().optional(),
});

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
      const [channels, aprendizaje, programados, quota, alcanceReal] = await Promise.all([
        getPlannerChannels(),
        bestSchedule(user.id, data.tzOffsetMin),
        listPlannedPosts(user.id),
        boostQuota(user),
        getAlcanceRealRed(),
      ]);
      return {
        ok: true as const,
        esAdmin: !!user.isAdmin,
        plan: user.plan ?? "free",
        quota,
        channels,
        alcanceReal,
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

export const setNivelFn = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      draft: draftSchema,
      nivel: z.enum(["local", "estatal", "nacional", "global"]),
      casa: z.boolean(),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      if (data.casa && !user.isAdmin) throw new Error("El modo casa es solo para administradores");
      const draft = await aplicarNivel({
        user,
        draft: (data.draft as PlanDraft) ?? emptyDraft(),
        nivel: data.nivel,
      });
      return { ok: true as const, draft };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

/**
 * [SUBIDA DIRECTA DE VIDEO — 2026-12-05] El navegador pide la
 * URL firmada, sube el archivo directo a Storage (sin pasar por
 * el chat) y despues manda solo la URL publica en el turno.
 */
export const subidaMediaFn = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      mime: z.string().min(3).max(60),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      const subida = await crearSubidaFirmada(user.id, data.mime);
      if (!subida) {
        return { ok: false as const, error: "No se pudo preparar la subida del archivo." };
      }
      return { ok: true as const, signedUrl: subida.signedUrl, publicUrl: subida.publicUrl };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : "Error inesperado" };
    }
  });

export const planChatFn = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      mensaje: z.string().min(1).max(2000),
      mediaDataUrl: z.string().max(4_500_000).optional(),
      // [SUBIDA DIRECTA DE VIDEO — 2026-12-05] URL publica de un
      // archivo ya subido a Storage por el navegador (un video no
      // cabe como data URL): el motor lo clasifica por su
      // extension y lo trata como el medio que es.
      mediaUrl: z.string().max(2000).optional(),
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
      const [channels, aprendizaje, aprendizajeContenido] = await Promise.all([
        getPlannerChannels(),
        bestSchedule(user.id, data.tzOffsetMin),
        getAprendizajeContenido(user.id),
      ]);
      let mediaUrl: string | undefined = data.mediaUrl || undefined;
      if (!mediaUrl && data.mediaDataUrl) {
        mediaUrl = (await stageDataUrlMedia(user.id, data.mediaDataUrl)) ?? undefined;
      }
      const result = await applyChatMessage({
        user,
        draft: (data.draft as PlanDraft) ?? emptyDraft(),
        mensaje: data.mensaje,
        mediaUrl,
        fuenteImportada: (data.fuenteImportada as PlanFuente | null) ?? null,
        tzOffsetMin: data.tzOffsetMin,
        now: new Date(),
        casa: data.casa,
        aprendizaje,
        aprendizajeContenido,
        channels,
        nichoDefecto: nichoDefectoDe(user),
      });
      // [CEREBRO DE MARKETING — 2026-11-29] Las manos hicieron el trabajo
      // (asignar/programar/publicar con los hechos en result.respuesta);
      // el cerebro pone la voz del estratega sobre esos hechos. Si la IA
      // no está disponible, la respuesta mecánica se entrega tal cual.
      let respuestaFinal = result.respuesta;
      // El plan de accion y su desenlace van EXACTOS: la voz del
      // cerebro no reescribe lo que Luis debe aprobar palabra por
      // palabra (dias, horas, textos).
      if (isRealAIEnabled() && !result.respuestaExacta) {
        try {
          const quota = await boostQuota(user);
          const totalDraft = result.draft.semanas.reduce((acc, w) => acc + w.slots.length, 0);
          const planInfo = data.casa
            ? "Modo casa: las publicaciones no consumen cuota."
            : quota.limite === null
              ? `Su plan ${user.plan ?? "free"} no tiene límite de compartidas.`
              : `Su plan es ${user.plan ?? "free"}: le quedan ${Math.max(0, quota.limite - quota.usados)} compartida(s) y el plan en armado lleva ${totalDraft} post(s). Si no le alcanza, invítalo con tacto a recargar o subir de plan en «Mi Plan & Saldo».`;
          const alcanceReal = await getAlcanceRealRed();
          const alcanceRealTxt =
            alcanceReal.total !== null
              ? ` Alcance REAL de la Red oficial: ${alcanceReal.total} seguidores medidos de las cuentas (${alcanceReal.porRed.map((r) => `${r.red}: ${r.seguidores}`).join(", ")}). Esa es la audiencia real; no cites bancos de comunidades como audiencia.${
                  alcanceReal.porPublicacion.alcancePromedio !== null
                    ? ` Las publicaciones difundidas por la Red alcanzan en promedio ${alcanceReal.porPublicacion.alcancePromedio} personas (mediana ${alcanceReal.porPublicacion.alcanceMediana}), medido en ${alcanceReal.porPublicacion.postsMedidos} publicacion(es) reales: usalo como el alcance esperado, dicho como historial medido, nunca como promesa.`
                    : ""
                }`
              : " La Red oficial aun no tiene medicion de seguidores; no inventes cifras de audiencia.";
          const estadoMes = result.draft.semanas
            .map((w) => `Semana ${w.semana}: ${w.fuente ? `llena (${w.slots.length} post(s), nicho ${nicheNombre(w.nicho as never)})` : "vacía"}`)
            .join(". ");
          const nichoActual =
            [...result.draft.semanas].reverse().find((w) => w.fuente)?.nicho ?? nichoDefectoDe(user);
          const cerebro = await generateMarketingBrainReplyOpenAI({
            mensajeUsuario: data.mensaje,
            hechos:
              result.respuesta +
              alcanceRealTxt +
              (result.publicarAhora ? " La publicación pedida sale AHORA MISMO en vivo." : ""),
            negocio: user.nombreNegocio || "su negocio",
            nicho: nicheNombre(nichoActual as never),
            ciudad: user.ciudad ?? "",
            aprendizaje: aprendizaje.resumen ?? "",
            planInfo,
            estadoMes,
            casa: data.casa,
          });
          if (cerebro.trim().length >= 30) respuestaFinal = cerebro.trim();
        } catch (err) {
          console.error("[planner] cerebro de marketing falló, va la respuesta mecánica:", err);
        }
      }
      return {
        ok: true as const,
        respuesta: respuestaFinal,
        draft: result.draft,
        publicarAhora: result.publicarAhora ?? null,
        copyAprobado: result.copyAprobado ?? null,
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
      copyAprobado: z.string().optional(),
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
      // [MODELO LINK — 2026-11-29] Sin compuerta de video: la difusion
      // lleva el LINK (portada + texto + link a la publicacion original);
      // el video se ve en la pagina del cliente, donde vive. Bloquear la
      // publicacion por no tener el archivo contradecia el modelo.
      const prep = await preparePublishNow({
        user,
        fuente,
        casa: data.casa,
        tzOffsetMin: data.tzOffsetMin,
        now: new Date(),
        nichoDefecto: nichoDefectoDe(user),
        copyPrevio: data.copyAprobado,
        aprendizajeContenido: await getAprendizajeContenido(user.id),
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
      return {
        ok: true as const,
        postId: postId ?? null,
        // [DIAGNOSTICO — 2026-11-30] Como ve el SERVIDOR la llave de
        // TikTok: si no empieza con «sb», el publicador pide publico
        // y TikTok rechaza a las apps sin revision. Se declara en el
        // veredicto en vez de adivinarlo desde el error generico.
        tiktokSandbox: (process.env.TIKTOK_CLIENT_KEY ?? "").startsWith("sb"),
        confirmacion: res.confirmacion ?? null,
        redes: prep.redes,
        superficies: res.surfaces.map((s) => ({
          red: s.red,
          ok: s.ok,
          error: s.error ?? null,
          channel_name: s.channel_name ?? null,
          aviso: s.aviso ?? null,
        })),
        programados,
      };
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

/**
 * [SALUD IA — 2026-11-29] Estado real del cerebro para la
 * Cabina y para Red PubliVende: la causa del fallo (motivo)
 * solo viaja si quien pregunta es administrador; al usuario
 * solo le llega si la IA responde o no, sin nombrar proveedor.
 */
export const aiHealthFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    try {
      const user = await requireUser(data.token);
      const health = await probeAiHealth();
      // [SALUD IMAGEN IA — 2026-12-07] La sonda de imagen solo se
      // corre (y solo se expone) al administrador: es la que dice por
      // que los posts salen sin imagen cuando salen sin imagen.
      const imagen = user.isAdmin ? await probeImageHealth(user.id) : null;
      return {
        ok: health.ok,
        checkedAt: health.checkedAt,
        ms: health.ms,
        ...(health.lento ? { lento: true } : {}),
        ...(user.isAdmin && health.motivo ? { motivo: health.motivo } : {}),
        ...(imagen
          ? {
              imagen: {
                ok: imagen.ok,
                checkedAt: imagen.checkedAt,
                ms: imagen.ms,
                ...(imagen.motivo ? { motivo: imagen.motivo } : {}),
              },
            }
          : {}),
      };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

/**
 * [TABLERO DE PROGRAMACION — 2026-12-03] Monitoreo de lo programado:
 * por salir (con reintentos y vencidos), publicados recientes y
 * errores con su causa. El usuario ve lo suyo; el admin ve todo.
 */
export const tableroFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireUser(data.token);
      const tablero = await getTablero(user);
      return { ok: true as const, tablero };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });
