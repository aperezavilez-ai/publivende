import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  Bot, User, Send, Sparkles, CalendarClock, X, Home, Briefcase, Rocket, Wallet, Paperclip,
  Facebook, Instagram, Music2, Youtube, AlertTriangle, Loader2, Check, Video,
} from "lucide-react";
import { getSessionToken } from "@/lib/production/session";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  aiHealthFn,
  cancelPlannedPostFn,
  getPlanPanelFn,
  planChatFn,
  programPlanFn,
  setNivelFn,
  publishNowFn,
  subidaMediaFn,
} from "@/lib/api/planner.functions";
import { fetchMetadataFromLink, type SourceMetadata } from "@/services/import/fetchMetadata";
import { ImportedPostPreview } from "@/components/ImportedPostPreview";
import { NICHO_CATALOG } from "@/services/import/inferNiche";
import type { PlanDraft, PlanFuente, PlanWeek } from "@/server/planner/engine";

export const Route = createFileRoute("/_app/dashboard")({
  validateSearch: (s: Record<string, unknown>): { link?: string } => ({
    link: typeof s.link === "string" ? s.link : undefined,
  }),
  component: CabinaDifusion,
});

/**
 * [CABINA IA — 2026-11-29] La Cabina ES la IA (corrección de Luis: no
 * pasos manuales con un recuadro de IA pegado abajo, ni funciones
 * duplicadas). El ABC: el usuario entra y habla con la IA; la IA le
 * PIDE la información que ocupa (el link, la semana), RELLENA todo
 * (análisis, nicho, textos, redes, días y horas) y al final le muestra
 * cómo queda programado su mes — o qué puede publicar ya — según las
 * compartidas de su plan, informándole siempre de qué le alcanza o
 * invitándolo a recargar / cambiar de plan. Publicar al momento también
 * vive en el chat («publícalo ya»). El motor es el del planificador
 * (planner/engine): cuota en boost_requests, aprendizaje de horarios,
 * modo casa para el admin.
 */

type Panel = Extract<Awaited<ReturnType<typeof getPlanPanelFn>>, { ok: true }>;
type Programado = Panel["programados"][number];
interface Mensaje {
  rol: "ia" | "user";
  texto: string;
}

// [PANEL LIMPIO — regla de Luis, 2026-11-29] En el panel inicial
// NO se guarda nada: ni el borrador, ni la vista previa, ni el
// chat. Lo ya programado o publicado vive DETRAS, en el reporte
// (Metricas), no en el panel. Al refrescar, el panel abre limpio.

function emptyDraftClient(): PlanDraft {
  return {
    semanas: [1, 2, 3, 4].map((semana) => ({
      semana,
      fuente: null,
      nicho: "general",
      nivel: "nacional",
      alcanceMin: 0,
      alcanceMax: 0,
      comunidades: 0,
      slots: [],
    })) as PlanWeek[],
  };
}

function fmtAlcance(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(".", ",")} M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(".", ",")} mil`;
  return `${n}`;
}

function fmtFecha(iso: string): string {
  const d = new Date(iso);
  return (
    d.toLocaleDateString("es-MX", { weekday: "short", day: "numeric", month: "short" }) +
    " · " +
    d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })
  );
}

function nichoLabel(id: string): string {
  return NICHO_CATALOG.find((n) => n.id === id)?.nombre ?? id;
}

function fuenteResumen(fuente: PlanFuente): string {
  if (fuente.tipo === "link") return fuente.titulo || fuente.texto?.slice(0, 90) || fuente.url || "Link";
  if (fuente.tipo === "tema") return `Tema: ${fuente.tema ?? ""}`;
  return "Propuesta libre de la IA";
}

const REDES_OFICIALES = [
  { red: "facebook", label: "Facebook", Icon: Facebook },
  { red: "instagram", label: "Instagram", Icon: Instagram },
  { red: "tiktok", label: "TikTok", Icon: Music2 },
  { red: "youtube", label: "YouTube (Google)", Icon: Youtube },
] as const;

function fuenteDesdeMeta(meta: SourceMetadata): PlanFuente {
  // Un «video» cuya URL es .jpg/.png es la PORTADA, no el video: se
  // etiqueta como imagen de apoyo y mediaTipo «video», para que la
  // compuerta de publicacion detenga el engano en vez de publicar
  // una foto creyendo que es video.
  const archivo = meta.mediaUrl ?? "";
  const pareceImagen = /\.(jpe?g|png|webp|gif)(\?|$)/i.test(archivo);
  const videoReal =
    meta.mediaType === "video" && archivo && !pareceImagen ? archivo : undefined;
  return {
    tipo: "link",
    negocio: meta.pageName || undefined,
    url: meta.url,
    titulo: meta.title,
    texto: meta.originalCaption || meta.linkDescription || "",
    imagen: videoReal ? undefined : archivo || undefined,
    video: videoReal,
    mediaTipo: meta.mediaType === "video" ? "video" : meta.mediaUrl ? "imagen" : "texto",
    // [DETECCION AUTOMATICA — 2026-12-05] El link es un video de
    // plataforma sin archivo: el plan lo declara y, por la
    // [REGLA DE FIDELIDAD — 2026-12-10], el distribuidor lo
    // respeta: portada como tarjeta en Facebook e Instagram y
    // TikTok/YouTube en espera del archivo real.
    esVideoPagina: meta.esVideoPagina || undefined,
  };
}

function CabinaDifusion() {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [casa, setCasa] = useState(false);
  const [draft, setDraft] = useState<PlanDraft>(emptyDraftClient);
  const [mensajes, setMensajes] = useState<Mensaje[]>([]);
  const [input, setInput] = useState("");
  const [adjunto, setAdjunto] = useState<string | null>(null);
  // [SUBIDA DE VIDEO — 2026-12-05] Video adjunto ya hospedado:
  // su URL publica viaja en el turno y el motor lo publica tal
  // cual en las cuatro redes.
  const [adjuntoVideo, setAdjuntoVideo] = useState<{ url: string; nombre: string } | null>(null);
  const [subiendoVideo, setSubiendoVideo] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // [SALUD IA — 2026-11-29] Si el cerebro no responde, la Cabina
  // lo DECLARA: nada de degradar en silencio a respuestas basicas.
  const [iaCaida, setIaCaida] = useState(false);
  useEffect(() => {
    let vivo = true;
    const revisar = async () => {
      const token = getSessionToken();
      if (!token) return;
      try {
        const res = await aiHealthFn({ data: { token } });
        if (vivo && "ok" in res) setIaCaida(!res.ok && !(res as { lento?: boolean }).lento);
      } catch {
        /* sin red contra el propio servidor: no se afirma nada */
      }
    };
    void revisar();
    const id = setInterval(() => void revisar(), 120_000);
    return () => {
      vivo = false;
      clearInterval(id);
    };
  }, []);

  const leerAdjunto = (file: File | undefined | null) => {
    if (!file) return;
    // [SUBIDA DE VIDEO — 2026-12-05] El clip acepta imagen o
    // video. La imagen viaja como siempre (data URL); el video
    // sube DIRECTO a Storage con URL firmada (no cabe por el
    // chat) y al turno solo llega su URL publica: ese archivo
    // real, con su audio, es el que sale en las cuatro redes.
    if (file.type.startsWith("video/")) {
      if (file.size > 50_000_000) {
        toast.error("El video pesa más de 50 MB; súbelo más ligero.");
        return;
      }
      void subirVideoAdjunto(file);
      return;
    }
    if (!file.type.startsWith("image/")) {
      toast.error("Solo se pueden adjuntar imágenes o videos.");
      return;
    }
    if (file.size > 2_500_000) {
      toast.error("La imagen pesa más de 2.5 MB; usa una más ligera.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setAdjunto(typeof reader.result === "string" ? reader.result : null);
    reader.readAsDataURL(file);
  };

  async function subirVideoAdjunto(file: File) {
    const token = getSessionToken();
    if (!token) {
      toast.error("Tu sesión expiró; vuelve a entrar.");
      return;
    }
    setSubiendoVideo(true);
    try {
      const prep = await subidaMediaFn({ data: { token, mime: file.type || "video/mp4" } });
      if (!prep.ok) {
        toast.error(prep.error);
        return;
      }
      const res = await fetch(prep.signedUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type || "video/mp4" },
        body: file,
      });
      if (!res.ok) {
        toast.error("La subida del video falló; inténtalo de nuevo.");
        return;
      }
      setAdjunto(null);
      setAdjuntoVideo({ url: prep.publicUrl, nombre: file.name });
      toast.success("Video listo: sale el archivo real en las cuatro redes.");
    } catch {
      toast.error("La subida del video falló; inténtalo de nuevo.");
    } finally {
      setSubiendoVideo(false);
    }
  }
  const [enviando, setEnviando] = useState(false);
  const [programando, setProgramando] = useState(false);
  const [publicando, setPublicando] = useState(false);
  // [CANCELAR TURNO — 2026-12-01] Cada turno de la IA lleva un numero;
  // cancelar lo invalida: la respuesta que llegue tarde se DESCARTA
  // (no se aplica al plan ni se publica) y el chat se libera al momento,
  // sin recargar la pagina. El calculo del servidor puede terminar por
  // su lado; lo que se cancela es la espera y la aplicacion del resultado.
  // (Luis tuvo que recargar la pagina para cancelar un turno eterno:
  // este boton es la salida que faltaba.)
  const turnoRef = useRef(0);
  // [ESPERA HONESTA — 2026-11-30] Nada de porcentajes fingidos:
  // el avance es un indicador vivo (giro + segundos reales) y el
  // estado «listo» cuando el servidor confirma. La barra vieja
  // subia sola hasta 92 y ahi se quedaba minutos esperando la
  // respuesta: Luis la juzgo en vivo y pidio la verdad.
  const [progreso, setProgreso] = useState<{ texto: string; listo?: boolean } | null>(null);
  const [esperaSeg, setEsperaSeg] = useState(0);
  useEffect(() => {
    if (!enviando && !publicando) {
      setEsperaSeg(0);
      return;
    }
    const iv = setInterval(() => setEsperaSeg((s) => s + 1), 1000);
    return () => clearInterval(iv);
  }, [enviando, publicando]);
  const faseEspera =
    esperaSeg < 5
      ? "Analizando tu link y leyendo el contenido…"
      : esperaSeg < 12
        ? "Entendiendo el negocio y el tema del contenido…"
        : esperaSeg < 25
          ? "Escribiendo los textos y eligiendo días y horas…"
          : "Ya casi: armando tu plan de acción…";
  const [fuenteActual, setFuenteActual] = useState<SourceMetadata | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const tzOffsetMin = new Date().getTimezoneOffset();

  const restantes =
    panel && panel.quota.limite !== null
      ? Math.max(0, panel.quota.limite - panel.quota.usados)
      : null;

  async function loadPanel() {
    const token = getSessionToken();
    if (!token) return;
    const res = await getPlanPanelFn({ data: { token, tzOffsetMin } });
    if (!res.ok) return;
    setPanel(res);
    setMensajes((m) => {
      if (m.length > 0) return m;
      const r =
        res.quota.limite === null
          ? null
          : Math.max(0, res.quota.limite - res.quota.usados);
      return [
        {
          rol: "ia",
          texto:
            `Hola, soy tu cerebro de marketing en PubliVende: analizo tu nicho y tu mercado, armo tu estrategia de viralización y publico por ti. Pégame el link de tu publicación y dime cómo lo quieres: ` +
            `«publícalo ya», «este link la semana 1», o armamos el mes completo semana por semana — yo relleno todo: textos, redes, días y horas.` +
            (res.aprendizaje.resumen ? ` ${res.aprendizaje.resumen}` : "") +
            (r !== null
              ? ` Con tu plan ${res.plan} tienes ${r} compartida(s) disponible(s); te voy avisando de qué te alcanza.`
              : ` Tu plan ${res.plan} no tiene límite de compartidas.`),
        },
      ];
    });
  }

  useEffect(() => {
    loadPanel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // [LA CABINA RECUERDA — 2026-12-01] La sesion de TRABAJO se guarda
  // en sessionStorage: el chat y la tarjeta del link en una clave, y
  // el borrador en una clave por modo (mio/casa). Salir a otra
  // seccion o refrescar la pagina ya NO borra lo que habia (Luis
  // perdio una corrida entera por ir a copiar una captura a Red
  // PubliVende y volver). sessionStorage vive solo en esta pestana
  // y muere al cerrarla: no se acumula nada entre dias y lo ya
  // programado/publicado sigue viviendo solo en Metricas. La
  // limpieza deliberada es el boton «Limpiar chat».
  const claveDraft = casa ? "pv-cabina-draft-casa" : "pv-cabina-draft-mio";
  const [sesionClaveDraft, setSesionClaveDraft] = useState<string | null>(null);
  const [chatHidratado, setChatHidratado] = useState(false);

  useEffect(() => {
    // Al montar: se recupera el chat y la tarjeta del link.
    try {
      const raw = sessionStorage.getItem("pv-cabina-chat");
      if (raw) {
        const s = JSON.parse(raw) as {
          mensajes?: Mensaje[];
          fuenteActual?: SourceMetadata | null;
        };
        if (s.mensajes?.length) setMensajes(s.mensajes);
        if (s.fuenteActual) setFuenteActual(s.fuenteActual);
      }
    } catch {
      /* sin almacenamiento: la sesion vive en memoria, como antes */
    }
    setChatHidratado(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Al montar o cambiar de modo: se recupera el borrador de ESE
    // modo; si no hay sesion guardada, abre vacio (como siempre).
    try {
      const raw = sessionStorage.getItem(claveDraft);
      if (raw) {
        setDraft(JSON.parse(raw) as PlanDraft);
      } else {
        setDraft(emptyDraftClient());
      }
    } catch {
      setDraft(emptyDraftClient());
    }
    setSesionClaveDraft(claveDraft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [casa]);

  useEffect(() => {
    // Guarda el chat y la tarjeta. Si la sesion esta virgen (sin
    // ningun mensaje del usuario ni tarjeta), no se guarda nada:
    // la visita nueva abre con el saludo fresco de siempre.
    if (!chatHidratado) return;
    try {
      const hayTrabajo = mensajes.some((m) => m.rol === "user") || !!fuenteActual;
      if (!hayTrabajo) {
        sessionStorage.removeItem("pv-cabina-chat");
        return;
      }
      sessionStorage.setItem("pv-cabina-chat", JSON.stringify({ mensajes, fuenteActual }));
    } catch {
      /* almacenamiento lleno o no disponible: sigue en memoria */
    }
  }, [mensajes, fuenteActual, chatHidratado]);

  useEffect(() => {
    // Guarda el borrador SOLO cuando la clave cargada es la del
    // modo actual: al cambiar de modo, la primera pasada trae el
    // borrador anterior y no debe escribirlo en la clave del otro.
    if (!sesionClaveDraft || sesionClaveDraft !== claveDraft) return;
    try {
      const hayTrabajo = draft.semanas.some((w) => w.fuente) || !!draft.propuesta;
      if (!hayTrabajo) {
        sessionStorage.removeItem(claveDraft);
        return;
      }
      sessionStorage.setItem(claveDraft, JSON.stringify(draft));
    } catch {
      /* almacenamiento lleno o no disponible: sigue en memoria */
    }
  }, [draft, sesionClaveDraft, claveDraft]);

  function limpiarChat() {
    // Limpieza DELIBERADA (orden de Luis): cada compartida es
    // independiente; esto borra la sesion de trabajo completa —
    // chat, tarjeta, adjunto y borrador de AMBOS modos — y la
    // Cabina abre limpia con su saludo.
    try {
      sessionStorage.removeItem("pv-cabina-chat");
      sessionStorage.removeItem("pv-cabina-draft-mio");
      sessionStorage.removeItem("pv-cabina-draft-casa");
    } catch {
      /* sin almacenamiento: basta con limpiar el estado */
    }
    setFuenteActual(null);
    setAdjunto(null);
    setAdjuntoVideo(null);
    setDraft(emptyDraftClient());
    setMensajes([]);
    loadPanel();
  }

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [mensajes, enviando, publicando]);

  function persistDraft(next: PlanDraft) {
    // El borrador se aplica al estado y la sesion de trabajo lo
    // guarda sola (efectos de sesion de abajo): salir a otra
    // seccion o refrescar ya no lo pierde.
    setDraft(next);
  }

  async function ejecutarPublicacion(fuente: PlanFuente, copyAprobado?: string) {
    const token = getSessionToken();
    if (!token) return;
    setPublicando(true);
    setProgreso({ texto: "Publicando en las cuentas oficiales…" });
    try {
      const res = await publishNowFn({ data: { token, fuente, tzOffsetMin, casa, copyAprobado } });
      if (!res.ok) {
        setProgreso(null);
        setMensajes((m) => [...m, { rol: "ia", texto: `No salió: ${res.error}` }]);
        return;
      }
      setProgreso({ texto: "Publicación completada", listo: true });
      setTimeout(() => setProgreso(null), 1800);
      setPanel((p) => (p ? { ...p, programados: res.programados } : p));
      const sup = res.superficies ?? [];
      const okRedes = sup.filter((s) => s.ok).map((s) => s.red);
      const malRedes = sup.filter((s) => !s.ok);
      const notasPrivado = sup.filter((s) => s.ok && s.channel_name?.includes("privado"));
      const notasBandeja = sup.filter((s) => s.ok && s.channel_name?.includes("Bandeja de TikTok"));
      const notasAviso = sup.filter((s) => s.ok && s.aviso);
      const textoRes = sup.length
        ? `Resultado real, red por red: salió en ${okRedes.join(", ") || "ninguna"}.` +
          (malRedes.length
            ? ` No salió en: ${malRedes.map((s) => `${s.red}${s.error ? ` (${s.error})` : ""}`).join(", ")}.`
            : " Todas las redes lo recibieron.") +
          (notasPrivado.length
            ? ` Ojo: ${notasPrivado.map((s) => s.red).join(", ")} salió como PRIVADO porque la app de TikTok aún no pasa su auditoría; será público cuando TikTok la apruebe.`
            : "") +
          (notasBandeja.length
            ? ` Ojo: ${notasBandeja.map((s) => s.red).join(", ")} llegó a la BANDEJA de la cuenta de TikTok como borrador — la app aún no está auditada y esa es la vía oficial de TikTok mientras tanto: ábrelo en la app de TikTok y dale publicar, y queda público con ese toque.`
            : "") +
          (notasAviso.length ? ` Ojo: ${notasAviso.map((s) => s.aviso).join(" ")}` : "") +
          (res.confirmacion?.ok
            ? " Te mandamos la confirmación por WhatsApp con los enlaces de tu publicación."
            : res.confirmacion
              ? ` La confirmación por WhatsApp no salió: ${res.confirmacion.error}.`
              : "") +
          " Quedó registrado abajo, en tu mes."
        : `¡Listo! Ya salió en vivo en ${res.redes.join(", ")} por las cuentas oficiales de PubliVende. Quedó registrado abajo, en tu mes.`;
      setMensajes((m) => [...m, { rol: "ia", texto: textoRes }]);
      toast.success("Publicado en las cuentas oficiales");
      loadPanel();
    } finally {
      setPublicando(false);
    }
  }

  async function hablarConIa(
    texto: string,
    fuenteImportada: PlanFuente | null,
    mediaDataUrl?: string,
    mediaUrlDirecta?: string,
  ) {
    const token = getSessionToken();
    if (!token || enviando) return;
    const miTurno = ++turnoRef.current;
    setMensajes((m) => [...m, { rol: "user", texto }]);
    setEnviando(true);
    try {
      const res = await planChatFn({
        data: { token, mensaje: texto, mediaDataUrl, mediaUrl: mediaUrlDirecta, draft, fuenteImportada, tzOffsetMin, casa },
      });
      // Turno cancelado mientras esperaba: la respuesta se descarta,
      // no toca el borrador ni publica nada.
      if (turnoRef.current !== miTurno) return;
      if (!res.ok) {
        toast.error(res.error);
        setMensajes((m) => [...m, { rol: "ia", texto: `Algo falló: ${res.error}` }]);
        return;
      }
      persistDraft(res.draft as PlanDraft);
      setMensajes((m) => [...m, { rol: "ia", texto: res.respuesta }]);
      if (res.publicarAhora) {
        await ejecutarPublicacion(
          res.publicarAhora as PlanFuente,
          (res as { copyAprobado?: string | null }).copyAprobado ?? undefined,
        );
      }
    } finally {
      // Solo apaga el indicador si este turno sigue siendo el vigente:
      // tras cancelar, el usuario pudo ya mandar otro turno.
      if (turnoRef.current === miTurno) setEnviando(false);
    }
  }

  function cancelarTurno() {
    turnoRef.current++;
    setEnviando(false);
    setMensajes((m) => [
      ...m,
      {
        rol: "ia",
        texto:
          "Cancelaste este turno: dejé de esperar la respuesta. Si el servidor la termina, se descarta y no se aplica a tu plan. Pídeme de nuevo cuando quieras.",
      },
    ]);
  }

  async function enviar() {
    const texto = input.trim();
    if ((!texto && !adjunto && !adjuntoVideo) || enviando || subiendoVideo) return;
    const mediaDataUrl = adjunto ?? undefined;
    const mediaUrlDirecta = adjuntoVideo?.url;
    setInput("");
    setAdjunto(null);
    setAdjuntoVideo(null);
    let fuenteImportada: PlanFuente | null = null;
    let avisoImportacion: string | null = null;
    const urlMatch = texto.match(/https?:\/\/[^\s)]+/i);
    if (urlMatch) {
      try {
        // SIN estas opciones la captacion NUNCA entra a la Graph API
        // y Facebook solo entrega la portada: el video se perdia.
        const fbCanal = panel?.channels.find((c) => c.red === "facebook");
        const meta = await fetchMetadataFromLink(urlMatch[0], {
          facebookConnected: !!fbCanal,
          facebookPageName: fbCanal?.nombre,
          facebookToken: "session",
        });
        setFuenteActual(meta);
        fuenteImportada = fuenteDesdeMeta(meta);
      } catch {
        // [LINK UNIVERSAL — 2026-12-01] El fallo de importacion se
        // DECLARA: antes este catch sustituia en silencio una fuente
        // vacia y el plan salia amputado (sin imagen ni texto) sin
        // que nadie supiera que el link nunca se leyo.
        fuenteImportada = { tipo: "link", url: urlMatch[0], mediaTipo: "texto" };
        avisoImportacion =
          "Ojo: no pude leer el contenido de ese link (puede ser privado o la pagina no lo expone), asi que arme el plan solo con la direccion, sin su imagen ni su texto. Si me pegas el texto o me adjuntas la imagen con el clip, sale completo en las cuatro redes.";
      }
    }
    await hablarConIa(
      texto ||
        (mediaUrlDirecta
          ? "Te adjunto un video para esta publicación"
          : "Te adjunto una imagen para esta publicación"),
      fuenteImportada,
      mediaDataUrl,
      mediaUrlDirecta,
    );
    if (avisoImportacion) {
      const aviso = avisoImportacion;
      setMensajes((m) => [...m, { rol: "ia", texto: aviso }]);
    }
  }

  async function asignarSemana(semana: number) {
    if (!fuenteActual || enviando) return;
    await hablarConIa(`este link lo quiero la semana ${semana}`, fuenteDesdeMeta(fuenteActual));
  }

  async function publicarActualYa() {
    if (!fuenteActual || publicando) return;
    setMensajes((m) => [...m, { rol: "user", texto: "Publícalo ya" }]);
    await ejecutarPublicacion(fuenteDesdeMeta(fuenteActual));
  }

  const totalSlots = draft.semanas.reduce((acc, w) => acc + w.slots.length, 0);
  const nivelActual = draft.semanas.find((w) => w.fuente)?.nivel ?? draft.semanas[0]?.nivel ?? "nacional";
  const [cambiandoNivel, setCambiandoNivel] = useState(false);

  async function cambiarNivel(nivel: "local" | "estatal" | "nacional" | "global") {
    const token = getSessionToken();
    if (!token || cambiandoNivel || nivel === nivelActual) return;
    setCambiandoNivel(true);
    try {
      const res = await setNivelFn({ data: { token, draft, nivel, casa } });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      persistDraft(res.draft as PlanDraft);
      toast.success(`Nivel ${nivel}: tu difusión sale a nivel ${nivel}`);
    } finally {
      setCambiandoNivel(false);
    }
  }

  async function programar() {
    const token = getSessionToken();
    if (!token || totalSlots === 0) return;
    setProgramando(true);
    try {
      const res = await programPlanFn({ data: { token, draft, casa } });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      if (res.programados > 0) {
        toast.success(`${res.programados} post(s) programados: saldrán solos a su hora`);
      }
      if (res.sinCuota > 0) {
        toast.warning(`${res.sinCuota} post(s) no entraron: se acabó la cuota de tu plan`);
      }
      for (const f of res.fallos) toast.error(`Semana ${f.semana}: ${f.motivo}`);
      if (res.sinCuota === 0 && res.fallos.length === 0) {
        persistDraft(emptyDraftClient());
        setMensajes((m) => [
          ...m,
          {
            rol: "ia",
            texto: `Tu mes quedó programado: ${res.programados} post(s) saldrán solos en sus días y horas. Lo programado ya no vive en este panel: queda registrado detrás, en tu reporte de Métricas, de donde lo consultas y lo descargas cuando quieras.`,
          },
        ]);
      }
      setPanel((p) => (p ? { ...p, programados: res.programadosLista } : p));
      loadPanel();
    } finally {
      setProgramando(false);
    }
  }

  async function cancelar(post: Programado) {
    const token = getSessionToken();
    if (!token) return;
    const res = await cancelPlannedPostFn({ data: { token, postId: post.id } });
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success("Publicación cancelada; la compartida volvió a tu cuota");
    setPanel((p) => (p ? { ...p, programados: res.programados } : p));
    loadPanel();
  }

  const programadosVisibles = (panel?.programados ?? []).filter((p) => p.casa === casa);

  // [PLAN A LA DERECHA - 2026-11-29] El plan de accion vive A LA
  // DERECHA de la publicacion, en su misma tarjeta, no abajo: se
  // aprueba sin bajar ni subir. Los botones de Publicar y Semana
  // de la tarjeta solo aparecen cuando el plan de esta publicacion
  // ya fue autorizado (su semana ya quedo en el borrador).
  const propuestaEsDeEstaFuente =
    !!draft.propuesta && !!fuenteActual && draft.propuesta.fuente.url === fuenteActual.url;
  const planAutorizado =
    !!fuenteActual &&
    draft.semanas.some((w) => !!w.fuente?.url && w.fuente.url === fuenteActual.url);
  const tarjetaPlan = draft.propuesta ? (
    <div className="min-w-0">
          <p className="text-sm font-semibold">
            Plan de acción — esperando tu aprobación (nada se ha{" "}
            {draft.propuesta.publicarAhora ? "publicado" : "programado"})
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {draft.propuesta.fuente.negocio || "Tu negocio"} ·{" "}
            {draft.propuesta.semanaPlan.detecto ?? ""} · Nivel {draft.propuesta.nivel} ·{" "}
            {draft.propuesta.origenHorario === "tuyo"
              ? "días y hora puestos por ti"
              : draft.propuesta.origenHorario === "historial"
                ? "días y hora de tu historial medido"
                : "días y hora de la plantilla inicial (aún sin historial medido)"}
          </p>
          <div className="mt-3 space-y-2">
            {draft.propuesta.semanaPlan.slots.map((s, i) => (
              <div key={i} className="min-w-0 rounded-md bg-muted/50 p-3 text-xs">
                <p className="font-medium">
                  {new Date(s.fecha).toLocaleString("es-MX", {
                    weekday: "long",
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}{" "}
                  — sale en: {s.redes.join(", ")}
                </p>
                <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{s.copy}</p>
              </div>
            ))}
          </div>
          {draft.propuesta.semanaPlan.nota && (
            <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
              {draft.propuesta.semanaPlan.nota}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={enviando || publicando}
              onClick={() =>
                void hablarConIa(
                  draft.propuesta!.publicarAhora ? "publícalo ya" : "sí, prográmalo",
                  null,
                )
              }
            >
              {draft.propuesta.publicarAhora ? "Sí, publicar ahora" : "Sí, programar así"}
            </Button>
            {!draft.propuesta.publicarAhora && (
              <Button
                size="sm"
                variant="outline"
                disabled={enviando || publicando}
                onClick={() => void hablarConIa("publícalo ya", null)}
              >
                Publicar ahora
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={enviando}
              onClick={() => void hablarConIa("cancela el plan", null)}
            >
              Descartar
            </Button>
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            O corrígelo en el chat: «los martes y jueves a las 18:00», «sin tiktok», «a nivel
            local»…
          </p>
    </div>
  ) : null;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6">
      {/* Encabezado: saldo siempre visible */}
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-primary">
            Plataforma de difusión con IA
          </p>
          <h1 className="text-2xl font-extrabold">Cabina de Difusión</h1>
          <p className="mt-1 max-w-xl text-sm text-muted-foreground">
            Habla con la IA: ella te pide lo que ocupa, rellena todo y difunde tu link por las
            cuentas oficiales y comunidades de tu nicho. No necesitas conectar tus cuentas.
          </p>
        </div>
        <Card className="flex items-center gap-3 px-4 py-3">
          <Wallet className="h-5 w-5 text-primary" />
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Saldo de compartidas
            </p>
            <p className="text-sm font-bold">
              {panel
                ? restantes === null
                  ? "Ilimitadas"
                  : `${restantes} disponible(s) · plan ${panel.plan}`
                : "…"}
            </p>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link to="/configuracion">Recargar</Link>
          </Button>
        </Card>
      </div>

      {panel?.esAdmin && (
        <div className="mb-4 inline-flex rounded-lg border p-1">
          <Button
            size="sm"
            variant={!casa ? "default" : "ghost"}
            onClick={() => setCasa(false)}
            className="gap-1.5"
          >
            <Briefcase className="h-4 w-4" /> Mis campañas
          </Button>
          <Button
            size="sm"
            variant={casa ? "default" : "ghost"}
            onClick={() => setCasa(true)}
            className="gap-1.5"
          >
            <Home className="h-4 w-4" /> Campaña de la casa
          </Button>
        </div>
      )}


      {casa && (
        <p className="mb-3 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          <strong className="text-foreground">Campaña de la casa = PubliVende creciendo:</strong>{" "}
          aquí la IA crea contenido de valor para cada nicho (con la invitación a PubliVende al
          final) y lo publica en las cuentas oficiales para ganar seguidores giro por giro. No es
          la campaña de un cliente.
        </p>
      )}

      {/* Las 4 redes oficiales y su conexión: siempre visibles */}
      {panel && (
        <Card className="mb-4 flex flex-nowrap items-center gap-2 overflow-x-auto px-4 py-3">
          <span className="shrink-0 whitespace-nowrap text-xs font-bold uppercase tracking-wide text-muted-foreground">
            Se comparte por la Red PubliVende:
          </span>
          {REDES_OFICIALES.map(({ red, label, Icon }) => {
            const canal = panel.channels.find((c) => c.red === red);
            return (
              <span
                key={red}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-medium",
                  canal ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "text-muted-foreground",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
                <span className={cn("h-1.5 w-1.5 rounded-full", canal ? "bg-emerald-500" : "bg-zinc-300")} />
                {canal ? canal.nombre : "sin conectar"}
                {canal
                  ? (() => {
                      const seg = panel.alcanceReal?.porRed.find((r) => r.red === red);
                      return seg ? ` · ${fmtAlcance(seg.seguidores)} seguidores` : "";
                    })()
                  : ""}
              </span>
            );
          })}
        </Card>
      )}

      {/* LA IA MANDA: el chat es la Cabina */}
      <Card className="flex min-h-[430px] flex-col p-0">
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <Sparkles className="h-5 w-5 text-primary" />
          <h2 className="font-bold">Tu IA de difusión</h2>
          <span className="text-xs text-muted-foreground">
            pégame tu link y dime cómo lo quieres — yo hago el resto
          </span>
          <button
            type="button"
            onClick={limpiarChat}
            className="ml-auto shrink-0 rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Limpiar chat
          </button>
        </div>
        {iaCaida && (
          <div className="flex items-start gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Mi cerebro de IA no está respondiendo: estoy trabajando con respuestas básicas.
              Puedo analizar tu link, programar y publicar igual, pero sin el análisis completo
              de marketing.
            </span>
          </div>
        )}
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {mensajes.map((m, i) => (
            <div key={i} className={cn("flex gap-2", m.rol === "user" && "flex-row-reverse")}>
              <div
                className={cn(
                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                  m.rol === "ia" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                )}
              >
                {m.rol === "ia" ? <Bot className="h-4 w-4" /> : <User className="h-4 w-4" />}
              </div>
              <div
                className={cn(
                  "max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed",
                  m.rol === "ia" ? "bg-muted/60" : "bg-primary text-primary-foreground",
                )}
              >
                {m.texto}
              </div>
            </div>
          ))}
          {(enviando || publicando) && (
            <div className="flex gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/10 text-primary">
                <Bot className="h-4 w-4" />
              </div>
              <div className="flex items-center gap-2 rounded-2xl bg-muted/60 px-3.5 py-2.5 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                <span>
                  {publicando ? "Publicando en las cuentas oficiales…" : "Estoy armando eso…"}
                  {esperaSeg > 0 ? ` (${esperaSeg}s)` : ""}
                </span>
                {enviando && !publicando && (
                  <button
                    type="button"
                    onClick={cancelarTurno}
                    className="ml-1 shrink-0 rounded-full border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                  >
                    Cancelar
                  </button>
                )}
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>
        {adjunto && (
          <div className="flex items-center gap-2 border-t px-3 pt-2.5">
            <img src={adjunto} alt="Imagen adjunta" className="h-10 w-10 rounded-md object-cover" />
            <span className="text-xs text-muted-foreground">
              Imagen lista: se agrega a la publicación (también sale en Instagram).
            </span>
            <button
              type="button"
              onClick={() => setAdjunto(null)}
              className="ml-auto text-muted-foreground hover:text-foreground"
              aria-label="Quitar imagen"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {adjuntoVideo && (
          <div className="flex items-center gap-2 border-t px-3 pt-2.5">
            <Video className="h-5 w-5 shrink-0 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">
              Video listo ({adjuntoVideo.nombre}): sale el archivo real, con su audio, en las cuatro redes.
            </span>
            <button
              type="button"
              onClick={() => setAdjuntoVideo(null)}
              className="ml-auto text-muted-foreground hover:text-foreground"
              aria-label="Quitar video"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {subiendoVideo && (
          <div className="flex items-center gap-2 border-t px-3 pt-2.5">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            <span className="text-xs text-muted-foreground">Subiendo tu video…</span>
          </div>
        )}
        <div className="flex gap-2 border-t p-3">
          <input
            ref={fileRef}
            type="file"
            accept="image/*,video/*"
            className="hidden"
            onChange={(e) => {
              leerAdjunto(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => fileRef.current?.click()}
            title="Adjuntar imagen o video"
            disabled={enviando || publicando || subiendoVideo}
          >
            <Paperclip className="h-4 w-4" />
          </Button>
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const file = [...e.clipboardData.files][0];
              if (file) {
                e.preventDefault();
                leerAdjunto(file);
              }
            }}
            onKeyDown={(e) => e.key === "Enter" && enviar()}
            placeholder="Pega tu link aquí: «este link la semana 1», «publícalo ya», «el mismo la semana 2»…"
            disabled={enviando || publicando}
          />
          <Button onClick={enviar} disabled={enviando || publicando || subiendoVideo || (!input.trim() && !adjunto && !adjuntoVideo)} className="gap-1.5">
            <Send className="h-4 w-4" /> Enviar
          </Button>
        </div>
      </Card>

      {/* Lo que la IA tiene en las manos: vista previa del link trabajado */}
      {fuenteActual && (
        <Card className="mt-4 p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
            <Rocket className="h-4 w-4 text-primary" /> Esto es lo que la IA está difundiendo
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <ImportedPostPreview
              platform={fuenteActual.platform}
              pageName={fuenteActual.pageName}
              caption={fuenteActual.originalCaption || ""}
              mediaUrl={fuenteActual.mediaUrl}
              mediaType={fuenteActual.mediaType}
              posterUrl={fuenteActual.coverUrl}
              linkTitle={fuenteActual.title}
              linkDescription={fuenteActual.linkDescription}
              linkUrl={fuenteActual.url}
            />
            <div className="flex min-w-0 flex-col justify-center gap-3">
              {propuestaEsDeEstaFuente ? (
                <div className="min-w-0 rounded-lg border-2 border-primary/60 p-3">{tarjetaPlan}</div>
              ) : planAutorizado ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    El plan de esta publicación ya está autorizado. ¿Qué sigue?
                  </p>
                  <div className="flex flex-col gap-2">
                    <Button onClick={publicarActualYa} disabled={publicando || enviando} className="gap-1.5 self-start">
                      <Rocket className="h-4 w-4" /> Publicar ahora
                    </Button>
                    <div className="flex flex-nowrap gap-2">
                      {[1, 2, 3, 4].map((n) => (
                        <Button
                          key={n}
                          variant="outline"
                          className="flex-1"
                          onClick={() => asignarSemana(n)}
                          disabled={enviando || publicando}
                        >
                          Semana {n}
                        </Button>
                      ))}
                    </div>
                  </div>
                </>
              ) : enviando ? (
                <div className="flex flex-col items-start gap-2 text-sm">
                  <span className="flex items-center gap-2 font-medium">
                    <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    La IA está trabajando… {esperaSeg > 0 ? `${esperaSeg}s` : ""}
                  </span>
                  <p className="text-muted-foreground">{faseEspera}</p>
                  <p className="text-xs text-muted-foreground">
                    En cuanto el plan esté listo aparece aquí mismo, a la derecha — sin bajar ni
                    subir.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-start gap-2">
                  <p className="text-sm text-muted-foreground">
                    La IA ya lo analizó. Su plan de acción aparecerá aquí mismo, a la derecha de la
                    publicación, para aprobarlo o corregirlo en el chat — sin bajar ni subir.
                  </p>
                  {/* [PLAN CON UN TOQUE — 2026-12-03] El texto solo
                      prometia un plan que nunca llegaba si el turno no
                      corria: ahora el boton lo genera en el acto. */}
                  <Button
                    onClick={() => void hablarConIa("Arma el plan de acción para este link", fuenteDesdeMeta(fuenteActual))}
                    disabled={enviando}
                    className="gap-1.5 self-start"
                  >
                    <Rocket className="h-4 w-4" /> Generar plan de acción
                  </Button>
                </div>
              )}
              {panel && (
                <p className="text-xs text-muted-foreground">
                  Sale en:{" "}
                  <strong>
                    {REDES_OFICIALES.filter(({ red }) => {
                      const conectada = panel.channels.some((c) => c.red === red);
                      if (!conectada) return false;
                      // [ESPERA HONESTA] Con el motor, imagen y video
                      // salen en las cuatro: TikTok y YouTube reciben
                      // el video que el motor genera del medio.
                      if (fuenteActual.mediaType === "video" || fuenteActual.mediaType === "imagen")
                        return true;
                      return red === "facebook";
                    })
                      .map(({ label }) => label)
                      .join(", ") || "ninguna red disponible"}
                  </strong>{" "}
                  — las cuentas oficiales de PubliVende.
                </p>
              )}
              {!casa && restantes !== null && (
                <p className="text-xs text-muted-foreground">
                  Cada publicación usa 1 compartida; te quedan {restantes}.
                </p>
              )}
            </div>
          </div>
          {/* [FIDELIDAD — 2026-12-10] El aviso de importacion en
              UNA linea corta y verdadera. La huella cruda de Meta
              (el muro de errores que se leia como un rechazo) ya
              no llega a la Cabina: vive en el registro del
              servidor. */}
          {fuenteActual.importDiag && (
            <p className="mt-3 break-words rounded-md bg-muted/60 p-2 text-[11px] leading-relaxed text-muted-foreground">
              {fuenteActual.importDiag}
            </p>
          )}
        </Card>
      )}

      {/* [ESPERA HONESTA] Avance de publicacion SIN porcentajes
          fingidos: barra en movimiento + segundos reales mientras
          el servidor trabaja, y barra completa solo al confirmar. */}
      {progreso && (
        <Card className="mt-4 p-4">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="flex items-center gap-2">
              {progreso.listo ? (
                <Check className="h-3.5 w-3.5 text-primary" />
              ) : (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              )}
              {progreso.texto}
            </span>
            {!progreso.listo && <span className="font-semibold">{esperaSeg}s</span>}
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            {progreso.listo ? (
              <div className="h-full w-full rounded-full bg-primary" />
            ) : (
              <div className="barra-indeterminada h-full w-2/5 rounded-full bg-primary" />
            )}
          </div>
          {!progreso.listo && (
            <p className="mt-2 text-xs text-muted-foreground">
              El resultado llega red por red en cuanto cada una confirma; TikTok y YouTube tardan
              más, por la conversión del video y su confirmación.
            </p>
          )}
        </Card>
      )}

      {/* [PLAN DE ACCION] Si la propuesta NO es de la publicacion en
          pantalla (p. ej. un tema sin link), su tarjeta vive aqui;
          si es de esta publicacion, va a su derecha, en su tarjeta. */}
      {draft.propuesta && !propuestaEsDeEstaFuente && (
        <Card className="mt-4 border-2 border-primary/60 p-4">{tarjetaPlan}</Card>
      )}

      {/* Nivel de alcance: las 4 opciones, en horizontal */}
      <Card className="mt-6 p-4">
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <Rocket className="h-4 w-4 text-primary" /> Nivel de alcance de tu difusión
        </div>
        <div className="flex gap-2">
          {(
            [
              ["local", "Local"],
              ["estatal", "Estatal"],
              ["nacional", "Nacional"],
              ["global", "Global"],
            ] as const
          ).map(([valor, etiqueta]) => (
            <Button
              key={valor}
              type="button"
              size="sm"
              className="flex-1"
              variant={nivelActual === valor ? "default" : "outline"}
              disabled={cambiandoNivel}
              onClick={() => void cambiarNivel(valor)}
            >
              {etiqueta}
            </Button>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Es el alcance de distribución con el que se publica: tu ciudad, tu estado, el país o
          el mundo. La audiencia real es la de tus cuentas oficiales, medida abajo — no un estimado.
        </p>
      </Card>

      {/* El resultado: así va tu mes */}
      <div className="mt-6 space-y-4">
        <Card className="p-4">
          <h3 className="mb-3 flex items-center gap-2 font-semibold">
            <CalendarClock className="h-4 w-4 text-primary" /> Así va tu mes — las 4 semanas
          </h3>
          {panel?.alcanceReal ? (
            <div className="mb-3 rounded-xl border bg-muted/30 p-3 text-xs">
              <p className="font-semibold text-foreground">Contabilidad de alcance — medido, no estimado</p>
              {panel.alcanceReal.total !== null ? (
                <p className="mt-1 text-muted-foreground">
                  Audiencia base de la Red:{" "}
                  <strong className="text-foreground">
                    {fmtAlcance(panel.alcanceReal.total)} seguidores
                  </strong>{" "}
                  (
                  {panel.alcanceReal.porRed
                    .map((r) => `${r.red}: ${fmtAlcance(r.seguidores)}`)
                    .join(" · ")}
                  )
                  {panel.alcanceReal.medidoEn ? ` · medido el ${panel.alcanceReal.medidoEn}` : ""}.
                </p>
              ) : (
                <p className="mt-1 text-muted-foreground">
                  La Red aún no tiene medición de seguidores: se mide sola desde las cuentas oficiales conectadas.
                </p>
              )}
              {panel.alcanceReal.porPublicacion.alcancePromedio !== null ? (
                <p className="mt-1 text-muted-foreground">
                  Esto es lo que tu publicación alcanza en la práctica: las difundidas por la Red llegan en
                  promedio a{" "}
                  <strong className="text-foreground">
                    {fmtAlcance(panel.alcanceReal.porPublicacion.alcancePromedio)} personas
                  </strong>{" "}
                  (mediana {fmtAlcance(panel.alcanceReal.porPublicacion.alcanceMediana ?? 0)}), medido en{" "}
                  {panel.alcanceReal.porPublicacion.postsMedidos} publicación(es) reales, post por post.
                </p>
              ) : (
                <p className="mt-1 text-muted-foreground">
                  Alcance por publicación: aún no hay publicaciones medidas; la primera medición llega sola
                  cuando la Red publique y las plataformas reporten.
                </p>
              )}
              <p className="mt-1 text-[11px] text-muted-foreground">
                Fuente: las APIs oficiales de cada red, vía Métricas. Cada cifra trae su origen y su fecha:
                nada aquí es estimado ni sembrado a mano.
              </p>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {draft.semanas.map((w) => (
              <div key={w.semana} className="rounded-xl border p-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold">Semana {w.semana}</span>
                  {w.fuente ? (
                    <Badge variant="secondary">{nichoLabel(w.nicho)}</Badge>
                  ) : (
                    <Badge variant="outline">vacía</Badge>
                  )}
                </div>
                {w.fuente ? (
                  <>
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                      {fuenteResumen(w.fuente)}
                    </p>
                    <p className="mt-1 text-xs">
                      Nivel {w.nivel} · sale por la Red oficial de PubliVende
                    </p>
                    {w.detecto && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">Giro: {w.detecto}</p>
                    )}
                    <ul className="mt-1.5 space-y-1">
                      {w.slots.map((s, i) => (
                        <li key={i} className="text-xs text-muted-foreground">
                          • {fmtFecha(s.fecha)} — {s.redes.join(", ")}
                          <span className="mt-0.5 line-clamp-3 block pl-2 text-[11px] italic">
                            “{s.copy}”
                          </span>
                        </li>
                      ))}
                    </ul>
                    {w.nota && <p className="mt-1.5 text-xs text-amber-600">{w.nota}</p>}
                  </>
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Pídesela a la IA en el chat: pégale un link o un tema para esta semana.
                  </p>
                )}
              </div>
            ))}
          </div>
          <Button className="mt-4 w-full" disabled={totalSlots === 0 || programando} onClick={programar}>
            {programando
              ? "Programando…"
              : `Programar el mes (${totalSlots} post${totalSlots === 1 ? "" : "s"})`}
          </Button>
          {!casa && panel && (
            <p className="mt-2 text-center text-xs text-muted-foreground">
              {restantes === null
                ? `Plan ${panel.plan}: compartidas ilimitadas.`
                : `Plan ${panel.plan}: te quedan ${restantes} compartida(s) — cada post programado usa una.`}
            </p>
          )}
          {casa && (
            <p className="mt-2 text-center text-xs text-muted-foreground">
              Modo casa: contenido propio para crecer las cuentas oficiales, sin cuota.
            </p>
          )}
        </Card>

      </div>
    </div>
  );
}
