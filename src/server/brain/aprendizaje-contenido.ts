import { and, desc, eq, gte, inArray } from "drizzle-orm";

import { getDb, schema } from "@/server/db";
import { HOOK_FEATURE_LABELS, hookFeatures, type HookFeature } from "@/lib/brain/hooks";

/**
 * [BUCLE QUE APRENDE — 2026-11-30] Lo que las publicaciones
 * MEDIDAS de ESTA cuenta ensenaron: que rasgos del gancho rindieron
 * mas interaccion y cual fue su mejor post. El planificador lo usa
 * dos veces: el redactor recibe la evidencia para imitar el ESTILO
 * ganador (nunca copiar el texto ni citar cifras) y el plan se lo
 * declara al usuario en una linea.
 *
 * Umbrales honestos para la escala de hoy (una cuenta): un post
 * cuenta como medido con 10+ vistas o alcance, y se habla solo con
 * 3+ posts medidos y 2+ posts por lado de cada rasgo. El calculo de
 * nicho de benchmarks.ts (5+ negocios, 10+ por lado) sigue siendo
 * el que manda cuando haya masa; este es el de la cuenta propia.
 * Sin datos suficientes devuelve hayDatos=false y el plan no cita
 * aprendizaje: no se inventa.
 */

export interface AprendizajeContenido {
  hayDatos: boolean;
  medidos: number;
  /** Linea para el usuario, dentro del texto del plan. */
  resumen: string | null;
  /** Evidencia compacta para el prompt del redactor. */
  bloque: string | null;
}

const DAY_MS = 86_400_000;
const MIN_BASE = 10;
const MIN_MEDIDOS = 3;
const MIN_POR_LADO = 2;

const VACIO: AprendizajeContenido = { hayDatos: false, medidos: 0, resumen: null, bloque: null };

export async function getAprendizajeContenido(userId: string): Promise<AprendizajeContenido> {
  try {
    const db = getDb();
    const desde = new Date(Date.now() - 90 * DAY_MS);
    const posts = await db
      .select({ id: schema.posts.id, copy: schema.posts.copy })
      .from(schema.posts)
      .where(
        and(
          eq(schema.posts.userId, userId),
          eq(schema.posts.estado, "publicado"),
          gte(schema.posts.fechaPublicacion, desde),
        ),
      )
      .orderBy(desc(schema.posts.fechaPublicacion))
      .limit(60);
    if (posts.length < MIN_MEDIDOS) return VACIO;

    const metrics = await db
      .select()
      .from(schema.postMetrics)
      .where(
        inArray(
          schema.postMetrics.postId,
          posts.map((p) => p.id),
        ),
      );
    const porPost = new Map<string, { base: number; inter: number }>();
    for (const m of metrics) {
      const acc = porPost.get(m.postId) ?? { base: 0, inter: 0 };
      acc.base += Math.max(m.alcance ?? 0, m.vistas ?? 0);
      acc.inter += m.likes + m.comentarios + m.compartidos + (m.guardados ?? 0);
      porPost.set(m.postId, acc);
    }
    const perf = posts
      .map((p) => {
        const m = porPost.get(p.id);
        if (!m || m.base < MIN_BASE) return null;
        return { copy: p.copy, rate: m.inter / m.base, base: m.base };
      })
      .filter((p): p is { copy: string; rate: number; base: number } => p !== null);
    if (perf.length < MIN_MEDIDOS) return { ...VACIO, medidos: perf.length };

    // Lift por rasgo dentro de la propia cuenta: tasa media con el
    // rasgo contra tasa media sin el rasgo.
    const lifts: Array<{ label: string; lift: number }> = [];
    for (const feature of Object.keys(HOOK_FEATURE_LABELS) as HookFeature[]) {
      const con = perf.filter((p) => hookFeatures(p.copy).includes(feature));
      const sin = perf.filter((p) => !hookFeatures(p.copy).includes(feature));
      if (con.length < MIN_POR_LADO || sin.length < MIN_POR_LADO) continue;
      const media = (xs: typeof perf) => xs.reduce((s, p) => s + p.rate, 0) / xs.length;
      const baseSin = media(sin);
      if (baseSin <= 0) continue;
      const lift = media(con) / baseSin - 1;
      if (lift >= 0.1) lifts.push({ label: HOOK_FEATURE_LABELS[feature], lift });
    }
    lifts.sort((a, b) => b.lift - a.lift);
    const top = lifts.slice(0, 3);
    const mejor = [...perf].sort((a, b) => b.rate - a.rate)[0];
    const mejorGancho = (mejor.copy.split(/\r?\n/).find((l) => l.trim().length > 0) ?? mejor.copy)
      .slice(0, 110)
      .trim();

    const pct = (n: number) => `${Math.round(n * 100)}%`;
    const rasgosTxt = top.length
      ? top.map((l) => `${l.label} (+${pct(l.lift)})`).join(", ")
      : "sin un rasgo dominante todavia";
    const resumen =
      `de tus ${perf.length} publicaciones medidas, lo que mas rinde es: ${rasgosTxt}. ` +
      `Tu mejor post medido abrio con: «${mejorGancho}». Los textos de este plan imitan ese estilo de gancho.`;
    const bloque =
      `LO QUE YA RINDIO EN ESTA CUENTA (medido en ${perf.length} publicaciones reales, no teoria): ${rasgosTxt}. ` +
      `Su mejor gancho medido abrio asi: «${mejorGancho}». ` +
      `Imita el ESTILO de ese gancho (su rasgo y su energia), sin copiar su texto y sin citar cifras de rendimiento en el post.`;
    return { hayDatos: true, medidos: perf.length, resumen, bloque };
  } catch {
    return VACIO;
  }
}
