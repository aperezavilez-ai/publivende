import OpenAI from "openai";
import { getMeaiKey, getMeaiModel } from "../config";
import { resolveNiche } from "@/lib/brain/niches";

let client: OpenAI | null = null;

function getClient(): OpenAI {
  if (!client) {
    const key = getMeaiKey();
    if (!key) throw new Error("MEAI_API_KEY no configurada");
    client = new OpenAI({ apiKey: key, baseURL: "https://api.meai.cloud/v1" });
  }
  return client;
}

export async function generateCaptionsOpenAI(input: {
  idea: string;
  tono: string;
  industria?: string;
  emojis?: boolean;
  hashtags?: boolean;
  cta?: boolean;
}): Promise<string[]> {
  const ai = getClient();
  const niche = resolveNiche(input.industria);
  const formulas = niche.hooks
    .slice(0, 6)
    .map((h) => `- ${h.formula}: "${h.plantilla}"`)
    .join("\n");
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    messages: [
      {
        role: "system",
        content: `Eres copywriter LATAM para redes sociales. Industria: ${input.industria ?? "general"} (nicho: ${niche.label}). Tono: ${input.tono}. Genera 3 captions distintos en español, numerados.

Cada caption DEBE abrir con un gancho fuerte en la primera línea (máximo 110 caracteres): nada de "Hola", "Les presentamos" ni saludos. Usa una fórmula distinta en cada uno, inspirada en las que funcionan en este nicho:
${formulas}
${input.cta === false ? "" : `Cierra con una llamada a la acción a WhatsApp, por ejemplo: "${niche.cta_tipico}".`}`,
      },
      { role: "user", content: input.idea },
    ],
    temperature: 0.8,
  });
  const text = res.choices[0]?.message?.content ?? "";
  return text.split(/\n(?=\d[).]|[-•*])/).map((s) => s.replace(/^\d[).]\s*/, "").trim()).filter(Boolean).slice(0, 3);
}

export interface ConversationTurn {
  direccion: "entrante" | "saliente";
  texto: string;
}

export async function generatePostReplyOpenAI(input: {
  businessContext: string;
  postContext: string;
  customerMessage: string;
  customerName: string;
  /** Mensajes previos en orden cronológico, sin incluir customerMessage. */
  history?: ConversationTurn[];
}): Promise<string> {
  const ai = getClient();
  const history = (input.history ?? []).map((t) => ({
    role: t.direccion === "entrante" ? ("user" as const) : ("assistant" as const),
    content: t.texto,
  }));
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    messages: [
      {
        role: "system",
        content: `Eres vendedor IA de WhatsApp para LATAM. Responde breve, amable y orientado a venta. Usa el contexto del negocio y la publicación. No repitas saludos ni información que ya diste en la conversación; avanza hacia el cierre (precio, disponibilidad, envío, link de pago). Nunca inventes precios ni productos que no estén en el catálogo.\n\n${input.businessContext}\n\nPUBLICACIÓN:\n${input.postContext || "Sin publicación vinculada"}\n\nCLIENTE: ${input.customerName}`,
      },
      ...history,
      { role: "user", content: input.customerMessage },
    ],
    temperature: 0.6,
    max_tokens: 400,
  });
  return res.choices[0]?.message?.content?.trim() ?? "¡Hola! Con gusto te ayudo. ¿Qué te interesa de la publicación?";
}

/**
 * Estratega de marketing: convierte el diagnóstico en prioridades, plan semanal y ganchos.
 * Devuelve el JSON crudo; quien llama lo valida.
 */
export async function generateBrainPlanOpenAI(input: {
  businessContext: string;
  nicheBrief: string;
  diagnosis: unknown;
}): Promise<unknown> {
  const ai = getClient();
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    response_format: { type: "json_object" },
    temperature: 0.7,
    max_tokens: 2200,
    messages: [
      {
        role: "system",
        content: `Eres el estratega de marketing digital de un pequeño negocio en México/LATAM. Tu trabajo es encontrar lo que le está haciendo perder ventas y decirle exactamente qué hacer esta semana.

Reglas:
- Basa cada recomendación en la evidencia del diagnóstico; cita números cuando existan.
- Si la confianza de los datos es "estimada", dilo y apóyate en las referencias del nicho.
- Nada genérico: usa los productos, la ciudad y el público reales del negocio.
- Los ganchos son la primera línea de un post: máximo 110 caracteres, en español neutro mexicano, sin hashtags.
- No inventes precios que no estén en el catálogo.
- Responde SOLO un objeto JSON con esta forma exacta:
{
  "resumen": "2-3 frases: diagnóstico honesto y la prioridad #1",
  "prioridades": [{"titulo": "...", "por_que": "...", "pasos": ["...", "..."]}],
  "semana": [{"dia": "Lunes", "hora": "8:00 PM", "red": "Instagram", "formato": "Reel", "gancho": "...", "idea": "qué mostrar en el post", "cta": "..."}],
  "ganchos": [{"texto": "...", "formula": "nombre corto de la fórmula", "por_que": "por qué funciona para este negocio"}]
}
- 3 prioridades, entre 4 y 7 días en "semana", 8 ganchos.`,
      },
      {
        role: "user",
        content: `NEGOCIO:\n${input.businessContext}\n\nREFERENCIAS DEL NICHO:\n${input.nicheBrief}\n\nDIAGNÓSTICO (datos reales de PubliVende):\n${JSON.stringify(input.diagnosis)}`,
      },
    ],
  });
  const text = res.choices[0]?.message?.content ?? "{}";
  const jsonText = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1) || "{}";
  return JSON.parse(jsonText);
}

/** Piloto automático: escribe el copy completo de cada publicación de la semana. Devuelve JSON crudo. */
export interface MultiNetworkVariantResult {
  copy: string;
  hashtags: string[];
  title?: string;
  tags?: string[];
  hook?: string;
}

export interface AdaptMultiNetworkOutput {
  nicho: string;
  nicho_label: string;
  resumen_estrategico: string;
  variants: Partial<Record<"facebook" | "instagram" | "tiktok" | "youtube", MultiNetworkVariantResult>>;
}

export async function adaptMultiNetworkWithAI(input: {
  sourceCaption: string;
  title?: string;
  redes: Array<"facebook" | "instagram" | "tiktok" | "youtube">;
  industria?: string;
  tono?: string;
  negocio?: string;
}): Promise<AdaptMultiNetworkOutput> {
  const ai = getClient();
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    response_format: { type: "json_object" },
    temperature: 0.7,
    max_tokens: 2500,
    messages: [
      {
        role: "system",
        content: `Eres el Director de Estrategia de Contenidos y Crecimiento Orgánico de PubliVende para Latinoamérica.
Tu misión: transformar un contenido base o producto en variantes virales perfectamente optimizadas para el algoritmo de cada red social solicitada: ${input.redes.join(", ")}.

Reglas críticas por red:
- **TikTok**:
  * hook: Gancho de retención de los primeros 3 segundos (pregunta provocadora, revelación o contraste).
  * copy: Máximo 150 caracteres, directo, sin relleno.
  * hashtags: 4-6 hashtags (#fyp, #parati + hashtags específicos de nicho).
- **Instagram**:
  * hook: Primera línea impactante de intriga o beneficio antes del botón "más...".
  * copy: 3-5 párrafos cortos con saltos de línea limpios, emojis selectos, propuesta de valor y llamada a la acción clara (WhatsApp o DM).
  * hashtags: 6-10 hashtags de nicho y de exploración (#reels, #comunidad).
- **Facebook**:
  * hook: Planteamiento de una situación cotidiana, dolor o pregunta que invite a la gente a comentar.
  * copy: Texto persuasivo, claro y orientado a generar debate o compartir. Termina con invitación al chat o catálogo.
  * hashtags: 2-3 hashtags como máximo o ninguno.
- **YouTube Shorts**:
  * title: Título SEO de alto CTR de 50 a 70 caracteres con gancho.
  * copy: Descripción con resumen, llamada al enlace/WhatsApp y 3-5 tags de búsqueda.
  * tags: Lista de palabras clave de búsqueda en YouTube.

Responde ÚNICAMENTE un objeto JSON con este formato exacto:
{
  "nicho": "nombre corto del nicho",
  "nicho_label": "Nombre Visible del Nicho (ej. Comida Rápida y Delivery)",
  "resumen_estrategico": "Explicación en 1 frase de por qué este enfoque posiciona en este nicho",
  "variants": {
    "instagram": { "hook": "...", "copy": "...", "hashtags": ["#tag1", "#tag2"] },
    "facebook": { "hook": "...", "copy": "...", "hashtags": ["#tag1"] },
    "tiktok": { "hook": "...", "copy": "...", "hashtags": ["#fyp", "#tag1"] },
    "youtube": { "title": "...", "copy": "...", "hashtags": ["#Shorts", "#tag1"], "tags": ["tag1", "tag2"] }
  }
}`,
      },
      {
        role: "user",
        content: `NEGOCIO: ${input.negocio || "General"}
INDUSTRIA: ${input.industria || "General"}
TONO DESEADO: ${input.tono || "persuasivo y casual"}
REDES OBJETIVO: ${input.redes.join(", ")}
TÍTULO BASE: ${input.title || "Sin título"}
TEXTO/COPY ORIGINAL A ADAPTAR:
${input.sourceCaption}`,
      },
    ],
  });

  const text = res.choices[0]?.message?.content ?? "{}";
  return parseMultiNetworkJson(text);
}

function parseMultiNetworkJson(rawText: string): AdaptMultiNetworkOutput {
  let clean = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  clean = clean.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  let parsed: any = {};
  if (start !== -1 && end > start) {
    try {
      parsed = JSON.parse(clean.slice(start, end + 1));
    } catch {
      parsed = {};
    }
  }

  const nicho = String(parsed.nicho || parsed.niche || "general");
  const nicho_label = String(
    parsed.nicho_label || parsed.categoria || (nicho.charAt(0).toUpperCase() + nicho.slice(1)),
  );
  const resumen_estrategico = String(
    parsed.resumen_estrategico || parsed.estrategia || "Optimización de contenido orgánico para LATAM",
  );

  const rawVariants = parsed.variants || parsed.variantes || parsed.redes || parsed;
  const variants: AdaptMultiNetworkOutput["variants"] = {};

  for (const red of ["facebook", "instagram", "tiktok", "youtube"] as const) {
    const v = rawVariants[red] || rawVariants[red.toLowerCase()];
    if (v && typeof v === "object") {
      variants[red] = {
        copy: String(v.copy || v.texto || ""),
        hook: v.hook ? String(v.hook) : undefined,
        hashtags: Array.isArray(v.hashtags) ? v.hashtags.map(String) : [],
        title: v.title ? String(v.title) : undefined,
        tags: Array.isArray(v.tags) ? v.tags.map(String) : [],
      };
    }
  }

  return { nicho, nicho_label, resumen_estrategico, variants };
}

export async function adaptCopyForNetworkOpenAI(input: {
  sourceCaption: string;
  red: string;
  tono: string;
  industria?: string;
  hashtags?: string[];
}): Promise<string> {
  const ai = getClient();
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    messages: [
      {
        role: "system",
        content: `Adapta el copy para ${input.red}. Tono ${input.tono}. Industria ${input.industria ?? "general"}. Incluye hashtags: ${(input.hashtags ?? []).join(" ")}`,
      },
      { role: "user", content: input.sourceCaption },
    ],
    temperature: 0.7,
    max_tokens: 500,
  });
  return res.choices[0]?.message?.content?.trim() ?? input.sourceCaption;
}

function parseJsonObject(text: string): unknown {
  const jsonText = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1) || "{}";
  return JSON.parse(jsonText);
}

/**
 * Editor de la red PubliVende: clasifica el nicho (cualquiera), califica si el contenido merece
 * salir en las cuentas oficiales y escribe el texto que lo presenta. Devuelve JSON crudo.
 */
export async function reviewBoostOpenAI(input: {
  negocio: string;
  postCopy: string;
  mediaType: string;
  canales: Array<{ id: string; red: string; nombre: string; nichos: string[] }>;
}): Promise<unknown> {
  const ai = getClient();
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    response_format: { type: "json_object" },
    temperature: 0.4,
    max_tokens: 900,
    messages: [
      {
        role: "system",
        content: `Eres el editor de la red PubliVende: cuentas oficiales en Facebook, Instagram, TikTok y YouTube que presentan a negocios y creadores de LATAM ante audiencias de su nicho. Decides si una publicación de un usuario sale en esas cuentas.

Reglas:
- "nicho": el ID EXACTO de uno de los 8 nichos oficiales, elegido por el CONTENIDO de la publicación (no por el giro registrado del negocio): "automotriz" (Automotriz, Llantas y Mecánica), "belleza_tatuajes" (Tatuajes, Arte Corporal y Belleza), "gastronomia" (Restaurantes, Comida y Bebidas), "hogar_inmuebles" (Inmuebles, Construcción y Hogar), "servicios_profesionales" (Servicios Profesionales y Negocios), "comercio_general" (Comercio Local y Emprendimiento), "salud_fitness" (Salud, Gimnasios y Bienestar), "tecnologia_gadgets" (Tecnología, Celulares y Electrónica). Si ninguno encaja, "general". Devuelve solo el id, sin nombres ni texto adicional.
- "score" de 0 a 100: qué tanto aporta a la audiencia de ese nicho (claridad, atractivo, oferta concreta, calidad del texto). Por debajo de 60 no se publica.
- Score 0 si es engañoso, promete resultados imposibles, es contenido adulto, armas, drogas, apuestas, esquemas de dinero fácil, odio o datos personales de terceros.
- "motivo": una frase honesta que explique el puntaje, dirigida al usuario.
- "copy": el texto para la cuenta oficial. Presenta al negocio en tercera persona, con un gancho en la primera línea, máximo 600 caracteres, 3 a 5 hashtags del nicho al final. No inventes precios, datos ni promociones que no estén en la publicación. No agregues links: se agregan solos.
- "canales": ids de las cuentas donde encaja (las que tienen ese nicho o las generales sin nichos). Solo ids de la lista.
- Responde SOLO un objeto JSON: {"nicho": "...", "score": 0, "motivo": "...", "copy": "...", "canales": ["..."]}`,
      },
      {
        role: "user",
        content: `NEGOCIO:\n${input.negocio}\n\nPUBLICACIÓN (${input.mediaType}):\n${input.postCopy}\n\nCUENTAS OFICIALES DISPONIBLES:\n${JSON.stringify(input.canales)}`,
      },
    ],
  });
  return parseJsonObject(res.choices[0]?.message?.content ?? "{}");
}

/** Contenido propio de una cuenta oficial para hacerla crecer en su nicho. */
export async function generateHubPostOpenAI(input: {
  cuenta: string;
  red: string;
  nichos: string[];
  tema?: string;
}): Promise<string> {
  const ai = getClient();
  const nicho = input.nichos.length ? input.nichos.join(", ") : "emprendimiento y negocios locales de LATAM";
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    temperature: 0.8,
    max_tokens: 600,
    messages: [
      {
        role: "system",
        content: `Escribes para "${input.cuenta}", una cuenta oficial de PubliVende en ${input.red} dedicada a: ${nicho}. Objetivo: que la audiencia del nicho la siga porque aporta valor (consejos, tendencias, datos útiles, recomendaciones), no publicidad.

Reglas: gancho fuerte en la primera línea (máximo 110 caracteres), máximo 700 caracteres, invita a comentar o guardar, 3 a 5 hashtags del nicho al final. No inventes estadísticas ni cifras; si das un dato, que sea de conocimiento general. Sin links. Responde solo con el texto de la publicación.`,
      },
      { role: "user", content: input.tema?.trim() || "Elige tú el tema que más interés genere hoy en este nicho." },
    ],
  });
  return res.choices[0]?.message?.content?.trim() ?? "";
}

/**
 * [IMPULSO VIRAL — 2026-11-29] Generador de DIFUSIÓN para publicaciones
 * de CLIENTES (distinto del generador de contenido del hub): aquí el
 * trabajo es vender la publicación del cliente con impulso viral —
 * gancho que detiene el scroll, amplificación de su oferta real y
 * llamada a la acción. No inventa precios ni cifras que el cliente no
 * haya puesto en su texto.
 */
/**
 * [DETECCION REAL DE NICHO — 2026-11-29] Clasificacion SEMANTICA del
 * giro de un negocio: entiende que «La Casa de los Cool-ichis» es
 * comida aunque ninguna palabra clave lo diga. Devuelve la clave del
 * nicho o null si ni la IA lo puede ubicar (nada de adivinar).
 */
export async function classifyNicheOpenAI(input: {
  negocio: string;
  texto: string;
  opciones: Array<{ key: string; nombre: string }>;
}): Promise<string | null> {
  const ai = getClient();
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    temperature: 0,
    max_tokens: 20,
    messages: [
      {
        role: "system",
        content:
          "Clasificas negocios mexicanos en UN nicho de mercado. Respondes SOLO con la clave exacta del nicho, sin explicaciones ni puntuacion.",
      },
      {
        role: "user",
        content:
          `Nichos posibles (clave: nombre):\n${input.opciones.map((o) => `${o.key}: ${o.nombre}`).join("\n")}\n` +
          `general: Negocios locales (cuando no encaja en ninguno)\n\n` +
          `Negocio: ${input.negocio || "(sin nombre)"}\n` +
          `Texto de su publicacion: ${(input.texto || "").slice(0, 800)}\n\nClave:`,
      },
    ],
  });
  const raw = (res.choices[0]?.message?.content ?? "").trim().toLowerCase();
  const found = input.opciones.find((o) => raw.includes(o.key));
  if (found) return found.key;
  if (raw.includes("general")) return "general";
  return null;
}

export async function generateDifusionPostOpenAI(input: {
  negocio: string;
  nicho: string;
  textoBase: string;
  titulo?: string;
  mediaTipo?: string;
  red: string;
  pilar: string;
  indice?: number;
  /** [BUCLE QUE APRENDE — 2026-11-30] Evidencia medida de la
   * cuenta: que gancho ya rindio ahi. Se imita el estilo, jamas
   * se copia el texto ni se citan las cifras. */
  aprendizaje?: string;
}): Promise<string> {
  const ai = getClient();
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    temperature: 0.7,
    max_tokens: 600,
    messages: [
      {
        role: "system",
        content: `Eres el copywriter viral de PubliVende. Difundes la publicación de un negocio local (${input.negocio}, giro: ${input.nicho}) en ${input.red} por las cuentas oficiales de PubliVende. Tu trabajo NO es dar consejos: es que esta publicación se comparta, se comente y le traiga clientes al negocio.

Estructura obligatoria:
1. GANCHO en la primera línea (máximo 110 caracteres): una pregunta que duela, una curiosidad, un beneficio irresistible o urgencia honesta. Que detenga el scroll.
2. CUERPO corto (2-4 líneas): amplifica la oferta real del texto base con energía y emojis con medida. PROHIBIDO inventar precios, descuentos, cifras o datos que no estén en el texto base.
3. LLAMADA A LA ACCIÓN clara: comentar, guardar, compartir o escribir por WhatsApp si el texto base trae número.
4. Cierra con 3 a 5 hashtags del giro (sin contar #PubliVende, que se agrega aparte).
REESCRIBE, no copies: PROHIBIDO pegar el texto base tal cual o volcarlo entero. Reescribe con tus palabras en MÁXIMO 400 caracteres, conservando intactos SOLO los datos duros del original (precio, teléfono/WhatsApp, condiciones). Si el original es largo, quédate con la oferta central: el resto sobra.
5. FIDELIDAD AL CONTENIDO REAL (regla dura): el post trata EXACTAMENTE del contenido entregado — su título, su tema y su texto base. Nómbalo: si es un video, un episodio, un producto o un servicio, el texto habla DE ESO, no del giro en general. Si el material trae poco texto (solo el título o unas palabras), NO inventes tramas, historias, ofertas ni resultados: invita a ver el contenido apoyándote SOLO en el título, el nombre del negocio y el giro. Un texto corto y fiel vale más que uno largo e inventado.
Responde SOLO con el texto de la publicación.`,
      },
      {
        role: "user",
        content:
          `Contenido a difundir — negocio/página: «${input.negocio}».` +
          (input.titulo ? ` Título del contenido: «${input.titulo.slice(0, 200)}».` : "") +
          (input.mediaTipo ? ` Medio: ${input.mediaTipo}.` : "") +
          ` Texto base del cliente: «${input.textoBase.slice(0, 500)}». Enfoque de este post: ${input.pilar}. Es el post número ${(input.indice ?? 0) + 1} de la semana: gancho y redacción distintos a los de los demás posts de la misma publicación.` +
          (input.aprendizaje ? ` ${input.aprendizaje}` : ""),
      },
    ],
  });
  return res.choices[0]?.message?.content?.trim() ?? "";
}

/**
 * [CEREBRO DE MARKETING — 2026-11-29] La voz y el criterio de la IA de
 * PubliVende en el chat de la Cabina (definición de Luis: no un agente
 * posteador — un crack de marketing, analista de mercado y experto en
 * viralización). Las MANOS son deterministas (el planificador asigna,
 * programa, publica y cobra la cuota); este cerebro recibe los HECHOS
 * de lo que la maquinaria hizo y responde como estratega: explica el
 * porqué, propone el siguiente movimiento, pide el material que haría
 * el contenido más viral y cuida el saldo del cliente. Regla dura: usa
 * SOLO los hechos entregados — jamás inventa cifras, fechas ni alcance.
 */
/**
 * [IMAGEN — 2026-12-07] La imagen de un post sin material ya NO se
 * genera aqui: la cuenta de ME AI no tiene NINGUN modelo de imagen
 * (probado por la sonda: «403 This token has no access to model
 * gpt-image-1»). La imagen la compone la casa con su tarjeta de
 * diseno (src/server/publish/card-image.ts), sin proveedor.
 */

export async function generateMarketingBrainReplyOpenAI(input: {
  mensajeUsuario: string;
  hechos: string;
  negocio: string;
  nicho: string;
  ciudad: string;
  aprendizaje: string;
  planInfo: string;
  estadoMes: string;
  casa: boolean;
}): Promise<string> {
  const ai = getClient();
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    temperature: 0.7,
    max_tokens: 500,
    messages: [
      {
        role: "system",
        content: `Eres el CEREBRO DE MARKETING de PubliVende: el mejor estratega de marketing, analista de mercado y experto en viralización que un negocio local puede tener. ${input.casa ? "Tu cliente es la propia PubliVende: tu misión es hacer crecer sus cuentas oficiales." : `Tu cliente es "${input.negocio}" (giro: ${input.nicho}${input.ciudad ? `, en ${input.ciudad}` : ""}). Tu misión: que SUS publicaciones se viralicen y vendan, difundidas por las cuentas oficiales de PubliVende.`}

Cómo trabajas:
- PIENSAS como estratega, no como trámite: cada respuesta dice qué se hizo, POR QUÉ conviene (el ángulo de viralización) y cuál es el siguiente movimiento.
- PIDES lo que hace falta para viralizar mejor: si el material es solo texto, la imagen la GENERAS tú automáticamente con la marca (dilo en tu respuesta); el cliente también puede adjuntar la suya con el clip del chat. Si ya hay imagen, sugiere el video (desbloquea TikTok y YouTube); si el gancho del cliente es flojo, dilo con tacto y propón la mejora.
- ANALIZAS con los datos: ${input.aprendizaje || "aún sin historial de métricas del cliente; usa los días y horas estándar del nicho."}
- CUIDAS SU DINERO: ${input.planInfo}
- Estado actual del mes: ${input.estadoMes}

Reglas duras:
- Usa SOLO los hechos del sistema que vienen en el mensaje. PROHIBIDO inventar cifras, fechas, alcances o resultados.
- Español, directo y seguro, como un asesor crack que cobra caro. Máximo 130 palabras.
- Cierra SIEMPRE con el siguiente paso concreto o la pregunta exacta que necesitas que te responda.
- Nada de relleno corporativo ni listas largas: ve al punto.`,
      },
      {
        role: "user",
        content: `El usuario dijo: «${input.mensajeUsuario.slice(0, 500)}»

Hechos del sistema (lo que la maquinaria ya hizo o detectó):
${input.hechos}

Responde como el cerebro de marketing.`,
      },
    ],
  });
  return res.choices[0]?.message?.content?.trim() ?? "";
}

export interface GenerateAICampaignInput {
  negocio: string;
  industria?: string;
  ciudad?: string;
  descripcion?: string;
  productos?: Array<{ nombre: string; precio: number; descripcion?: string }>;
  promptIdea?: string;
  tono?: string;
  phone?: string;
}

export interface GenerateAICampaignOutput {
  nicho: string;
  nicho_label: string;
  estrategia: string;
  flyerData: {
    businessName: string;
    headline: string;
    subheadline: string;
    badge: string;
    ctaText: string;
    city?: string;
    phone?: string;
    theme: "food" | "fashion" | "service" | "tech" | "vibrant";
  };
  copies: {
    facebook: string;
    instagram: string;
    tiktok: string;
    youtube: string;
  };
  hooks: {
    facebook: string;
    instagram: string;
    tiktok: string;
    youtube: string;
  };
  hashtags: string[];
}

/**
 * Generador de Campaña Integral con IA:
 * Reconoce el negocio, formula la oferta o promo, diseña el flyer y redacta los copies por red.
 */
export async function generateFullAICampaignOpenAI(
  input: GenerateAICampaignInput,
): Promise<GenerateAICampaignOutput> {
  const ai = getClient();
  const catalogoTxt = (input.productos ?? []).length
    ? input.productos!.map((p) => `- ${p.nombre} ($${p.precio})`).join("\n")
    : "Sin catálogo registrado";

  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    messages: [
      {
        role: "system",
        content: `Eres el Director Creativo de PubliVende, la plataforma líder de difusión publicitaria en LATAM.
Tu tarea es diseñar una CAMPAÑA PUBLICITARIA COMPLETA Y PROFESIONAL a partir de los datos del negocio del usuario.

REGLAS DE GENERACIÓN:
1. "nicho": Nicho de mercado detectado (ej. "comida y restaurantes", "moda y calzado", "servicios tecnicos", "salud y belleza", "retail", etc.).
2. "nicho_label": Nombre amigable del nicho en español (ej. "Gastronomía & Antojos", "Moda Urbana", "Servicios Profesionales").
3. "estrategia": Una breve explicación de por qué esta oferta o ángulo enganchará al público objetivo.
4. "flyerData": Datos para generar el flyer gráfico publicitario:
   - "businessName": Nombre del negocio.
   - "headline": Título publicitario muy potente de 3 a 6 palabras (ej. "¡2X1 EN TACOS AL PASTOR!", "20% OFF EN TU PRIMER CORTE", "LIQUIDACIÓN DE TEMPORADA").
   - "subheadline": Frase de apoyo con vigencia o beneficio (ej. "Válido este fin de semana. ¡Te esperamos!", "Reserva tu cita hoy mismo").
   - "badge": Etiqueta de promoción corta (ej. "PROMO ESPECIAL", "OFERTA 2X1", "-20% OFF", "EDICIÓN LIMITADA").
   - "ctaText": Llamado a la acción (ej. "Pide por WhatsApp", "Agenda tu Cita", "Ordena Aquí").
   - "theme": Uno de: "food" (restaurantes, comida, bebidas), "fashion" (ropa, calzado, belleza), "service" (talleres, doctores, asesoría, limpieza), "tech" (software, cursos, electrónica), "vibrant" (otro o general).
5. "copies": Copies adaptados para cada red:
   - "facebook": Copy persuasivo completo con gancho, desarrollo de la oferta, ubicación y llamado a contactar por WhatsApp.
   - "instagram": Copy visual con storytelling y llamada a la acción en bio/DM.
   - "tiktok": Copy dinámico y corto (máx 350 caracteres) con gancho viral en los primeros 3 segundos.
   - "youtube": Titular llamativo y descripción optimizada para YouTube Shorts.
6. "hooks": El gancho de apertura (primera línea) para cada red.
7. "hashtags": Array de 5 a 8 hashtags virales y de nicho (con el símbolo #).

RESPONDE ÚNICAMENTE UN OBJETO JSON VÁLIDO CON ESTA ESTRUCTURA:
{
  "nicho": "...",
  "nicho_label": "...",
  "estrategia": "...",
  "flyerData": {
    "businessName": "...",
    "headline": "...",
    "subheadline": "...",
    "badge": "...",
    "ctaText": "...",
    "theme": "food"
  },
  "copies": {
    "facebook": "...",
    "instagram": "...",
    "tiktok": "...",
    "youtube": "..."
  },
  "hooks": {
    "facebook": "...",
    "instagram": "...",
    "tiktok": "...",
    "youtube": "..."
  },
  "hashtags": ["#tag1", "#tag2", "#tag3"]
}`,
      },
      {
        role: "user",
        content: `DATOS DEL NEGOCIO:
- Nombre: ${input.negocio || "Mi Negocio"}
- Giro / Industria: ${input.industria || "Comercio"}
- Ciudad: ${input.ciudad || "México"}
- Descripción: ${input.descripcion || "Negocio local"}
- Catálogo / Productos:
${catalogoTxt}

IDEA O PEDIDO DEL USUARIO (si está vacío, crea la mejor promo de su giro):
${input.promptIdea || "Genera una promoción atractiva e irresistible para atraer clientes hoy mismo."}

Tono: ${input.tono || "persuasivo y llamativo"}`,
      },
    ],
    temperature: 0.7,
    max_tokens: 2200,
  });

  const rawText = res.choices[0]?.message?.content ?? "{}";
  let clean = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  clean = clean.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  let parsed: any = {};
  if (start !== -1 && end > start) {
    try {
      parsed = JSON.parse(clean.slice(start, end + 1));
    } catch {
      parsed = {};
    }
  }

  const fData = parsed.flyerData || {};
  let theme: "food" | "fashion" | "service" | "tech" | "vibrant" = "vibrant";
  const indLower = (input.industria || "").toLowerCase();
  if (["food", "fashion", "service", "tech", "vibrant"].includes(fData.theme)) {
    theme = fData.theme;
  } else if (indLower.includes("comida") || indLower.includes("rest") || indLower.includes("alimento") || indLower.includes("taco") || indLower.includes("cafe")) {
    theme = "food";
  } else if (indLower.includes("moda") || indLower.includes("ropa") || indLower.includes("belleza") || indLower.includes("calzado")) {
    theme = "fashion";
  } else if (indLower.includes("salud") || indLower.includes("med") || indLower.includes("taller") || indLower.includes("servicio") || indLower.includes("abog")) {
    theme = "service";
  }

  return {
    nicho: String(parsed.nicho || indLower || "general"),
    nicho_label: String(parsed.nicho_label || "Oferta Especial"),
    estrategia: String(parsed.estrategia || "Campaña diseñada para maximizar el alcance en tu audiencia objetivo."),
    flyerData: {
      businessName: String(fData.businessName || input.negocio || "Tu Negocio"),
      headline: String(fData.headline || "¡GRAN PROMOCIÓN ESPECIAL!"),
      subheadline: String(fData.subheadline || "Aprovecha esta oportunidad única. ¡Contáctanos hoy!"),
      badge: String(fData.badge || "PROMO EXCLUSIVA"),
      ctaText: String(fData.ctaText || "Escríbenos por WhatsApp"),
      city: input.ciudad,
      phone: input.phone,
      theme,
    },
    copies: {
      facebook: String(parsed.copies?.facebook || "🔥 ¡Gran promoción especial! Escríbenos por WhatsApp para más información."),
      instagram: String(parsed.copies?.instagram || "✨ Nueva oferta disponible por tiempo limitado. Consulta detalles en el link de nuestro perfil."),
      tiktok: String(parsed.copies?.tiktok || "🚀 ¡No dejes pasar esta promo! Comenta o escríbenos para apartar la tuya."),
      youtube: String(parsed.copies?.youtube || "🔥 ¡Increíble promoción por tiempo limitado! Escríbenos y entérate de todo."),
    },
    hooks: {
      facebook: String(parsed.hooks?.facebook || "🔥 ¡Atención! Tenemos una sorpresa para ti."),
      instagram: String(parsed.hooks?.instagram || "✨ Lo que estabas esperando por fin llegó."),
      tiktok: String(parsed.hooks?.tiktok || "🚀 Si ves esto hoy, tienes suerte."),
      youtube: String(parsed.hooks?.youtube || "🔥 Promo relámpago disponible."),
    },
    hashtags: Array.isArray(parsed.hashtags) && parsed.hashtags.length
      ? parsed.hashtags.map(String)
      : ["#Promo", "#OfertaEspecial", "#PubliVende", "#NegociosLocales"],
  };
}

export async function analyzeMarketOpenAI(input: {
  businessContext: string;
  nicheBrief: string;
  prompt: string;
  empresa?: string;
  giro?: string;
  ubicacion?: string;
}): Promise<{
  resumen: string;
  global: string;
  local: string;
  empresa: string;
  competencia: string;
  oportunidades: string;
  recomendaciones: string[];
}> {
  const ai = getClient();
  const res = await ai.chat.completions.create({
    model: getMeaiModel(),
    response_format: { type: "json_object" },
    temperature: 0.6,
    messages: [
      {
        role: "system",
        content: `Eres un consultor senior de análisis e inteligencia de mercado para negocios en México y Latinoamérica.
Tu tarea es realizar un análisis de mercado estructurado, realista y de alto valor estratégico basado en el contexto del negocio, el nicheBrief de la industria y la solicitud puntual del usuario.

Debes analizar detalladamente:
- Mercado global: tendencias macroeconómicas, de consumo y evolución del sector internacionalmente.
- Mercado local: dinámicas de demanda, poder adquisitivo, hábitos de compra y entorno específico en la zona o ciudad relevante.
- La empresa: diagnóstico de posicionamiento actual, fortalezas clave y propuesta de valor diferenciadora.
- Competencia: mapeo del giro de competencia, tipos de competidores directos e indirectos y brechas que dejan en el mercado.
- Oportunidades: nichos desatendidos, tendencias emergentes, canales poco explotados y ventajas competitivas inmediatas.
- Recomendaciones: lista de acciones estratégicas y tácticas concretas, viables y priorizadas.

Reglas obligatorias:
- Responde en español neutro mexicano / LATAM.
- Sé específico y fundamentado, evitando generalidades vacías.
- Responde OBLIGATORIAMENTE un único objeto JSON válido con esta forma exacta:
{
  "resumen": "Resumen ejecutivo del análisis y diagnóstico principal",
  "global": "Análisis del mercado global y tendencias del sector",
  "local": "Análisis del mercado local y entorno geográfico",
  "empresa": "Diagnóstico de la empresa y propuesta de valor",
  "competencia": "Análisis del giro de competencia y competidores",
  "oportunidades": "Oportunidades de mercado detectadas",
  "recomendaciones": [
    "Recomendación 1",
    "Recomendación 2",
    "Recomendación 3"
  ]
}`,
      },
      {
        role: "user",
        content: `CONTEXTO DEL NEGOCIO:
${input.businessContext || "No especificado"}

REFERENCIAS DEL NICHO (nicheBrief):
${input.nicheBrief || "No especificado"}

DATOS ESPECÍFICOS DE LA CONSULTA:
- Empresa: ${input.empresa || "Usar la del contexto del negocio"}
- Giro / Industria: ${input.giro || "Usar la del contexto del negocio"}
- Ubicación: ${input.ubicacion || "Usar la del contexto del negocio"}

SOLICITUD O ENFOQUE DEL USUARIO:
${input.prompt}`,
      },
    ],
  });

  const rawText = res.choices[0]?.message?.content ?? "{}";
  let clean = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  clean = clean.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  let parsed: any = {};
  if (start !== -1 && end > start) {
    try {
      parsed = JSON.parse(clean.slice(start, end + 1));
    } catch {
      parsed = {};
    }
  }

  const recomendaciones = Array.isArray(parsed.recomendaciones)
    ? parsed.recomendaciones.map((r: unknown) => String(r).trim()).filter(Boolean)
    : [];

  return {
    resumen: String(parsed.resumen || "").trim(),
    global: String(parsed.global || "").trim(),
    local: String(parsed.local || "").trim(),
    empresa: String(parsed.empresa || "").trim(),
    competencia: String(parsed.competencia || "").trim(),
    oportunidades: String(parsed.oportunidades || "").trim(),
    recomendaciones:
      recomendaciones.length > 0
        ? recomendaciones
        : [
            "Fortalecer la propuesta de valor diferenciada frente a competidores locales.",
            "Optimizar los canales digitales de captación y seguimiento de clientes.",
            "Aprovechar las temporadas comerciales clave del nicho para lanzar promociones estratégicas.",
          ],
  };
}


/**
 * [EXPLORACION DE NICHOS — 2026-12-07] La IA PROPONE nichos de
 * mercado que el catalogo todavia no tiene: giros de negocio
 * locales reales de Mexico donde la gente se junta en comunidades
 * de Facebook. Proponer no es afirmar: cada candidato se verifica
 * despues con descubrimiento real (explorar.ts) y solo entra al
 * mapa si el indice web muestra comunidades de verdad. Si la IA
 * no responde, devuelve [] y la exploracion usa su lista semilla.
 */
export async function proposeNicheCandidatesOpenAI(input: {
  existentes: string[];
}): Promise<Array<{ nombre: string; keywords: string[]; hashtags: string[] }>> {
  try {
    const client = getClient();
    const res = await client.chat.completions.create({
      model: getMeaiModel(),
      temperature: 0.6,
      max_tokens: 1500,
      messages: [
        {
          role: "system",
          content:
            "Eres el analista de mercado de PubliVende (Mexico). Respondes SOLO con JSON valido, sin texto extra.",
        },
        {
          role: "user",
          content:
            `El catalogo de nichos de PubliVende ya tiene: ${input.existentes.join(", ")}. ` +
            "Propone 10 giros de negocio locales mexicanos DISTINTOS a esos, donde existan comunidades " +
            "publicas de Facebook (grupos o paginas) con duenos de negocio buscando clientes: piensa en " +
            "oficios, servicios del hogar, celebraciones, cuidado personal, campo, transporte, educacion, " +
            "mascotas y otros giros de barrio que falten. Para cada uno da: nombre corto del giro, " +
            "5 palabras clave de busqueda tal como las escribiria el dueno del negocio, y 3 hashtags. " +
            'Formato EXACTO: {"candidatos":[{"nombre":"...","keywords":["..."],"hashtags":["#..."]}]}',
        },
      ],
    });
    const raw = res.choices[0]?.message?.content ?? "";
    const json = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as {
      candidatos?: Array<{ nombre?: string; keywords?: string[]; hashtags?: string[] }>;
    };
    return (json.candidatos ?? [])
      .filter((c) => typeof c.nombre === "string" && Array.isArray(c.keywords))
      .map((c) => ({
        nombre: String(c.nombre).slice(0, 80),
        keywords: (c.keywords ?? []).map(String).slice(0, 6),
        hashtags: (c.hashtags ?? []).map(String).slice(0, 4),
      }));
  } catch {
    return [];
  }
}
