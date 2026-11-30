import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Bot, User, Send, Sparkles, CalendarClock, X, Home, Briefcase, Link2,
} from "lucide-react";
import { getSessionToken } from "@/lib/production/session";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  cancelPlannedPostFn,
  getPlanPanelFn,
  planChatFn,
  programPlanFn,
} from "@/lib/api/planner.functions";
import { fetchMetadataFromLink, type SourceMetadata } from "@/services/import/fetchMetadata";
import { NICHO_CATALOG } from "@/services/import/inferNiche";
import type { PlanDraft, PlanFuente, PlanWeek } from "@/server/planner/engine";

/**
 * [PLAN DEL MES INTEGRADO EN LA CABINA — 2026-11-29]
 * Corrección de Luis: NO dos opciones separadas (Cabina / Plan con IA).
 * Una sola Cabina homologada: todo parte del link del Paso 1 y la IA, en
 * la misma Cabina, ayuda a armar las publicaciones de todo el mes por
 * semanas (1-4). Esta sección vive bajo el flujo de compartir: el link
 * analizado en el Paso 1 se asigna a una semana con un toque, y el chat
 * de la sección acepta instrucciones («el mismo la semana 2», «quita la
 * semana 3», «propón la semana 4») y links pegados directamente.
 * El motor es el del Plan IA (planner/engine): cuota por plan vía
 * boost_requests, aprendizaje de horarios desde las métricas, modo casa
 * para el admin. La pantalla separada /plan-ia se eliminó.
 */

type Panel = Extract<Awaited<ReturnType<typeof getPlanPanelFn>>, { ok: true }>;
type Programado = Panel["programados"][number];
interface Mensaje {
  rol: "ia" | "user";
  texto: string;
}

const DRAFT_KEY = (casa: boolean) => `plan-ia-draft-v1:${casa ? "casa" : "mio"}`;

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

export function fuenteDesdeMeta(meta: SourceMetadata): PlanFuente {
  return {
    tipo: "link",
    url: meta.url,
    titulo: meta.title,
    texto: meta.originalCaption || meta.linkDescription || "",
    imagen: meta.mediaType !== "video" && meta.mediaUrl ? meta.mediaUrl : undefined,
    video: meta.mediaType === "video" ? meta.mediaUrl : undefined,
    mediaTipo: meta.mediaType === "video" ? "video" : meta.mediaUrl ? "imagen" : "texto",
  };
}

export function PlanDelMes({ sourceMeta }: { sourceMeta: SourceMetadata | null }) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [casa, setCasa] = useState(false);
  const [draft, setDraft] = useState<PlanDraft>(emptyDraftClient);
  const [mensajes, setMensajes] = useState<Mensaje[]>([]);
  const [input, setInput] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [programando, setProgramando] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const tzOffsetMin = new Date().getTimezoneOffset();

  async function loadPanel() {
    const token = getSessionToken();
    if (!token) return;
    const res = await getPlanPanelFn({ data: { token, tzOffsetMin } });
    if (!res.ok) return;
    setPanel(res);
    if (mensajes.length === 0) {
      const restantes =
        res.quota.limite === null ? null : Math.max(0, res.quota.limite - res.quota.usados);
      setMensajes([
        {
          rol: "ia",
          texto:
            `Aquí armamos tu mes: el link que analices en el Paso 1 lo mandas a la semana que quieras con los botones de abajo, o pégame un link aquí y dime la semana.` +
            (res.aprendizaje.resumen ? ` ${res.aprendizaje.resumen}` : "") +
            (restantes !== null
              ? ` Tu plan ${res.plan} tiene ${restantes} compartida(s) disponible(s).`
              : ""),
        },
      ]);
    }
  }

  useEffect(() => {
    loadPanel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY(casa));
      setDraft(raw ? (JSON.parse(raw) as PlanDraft) : emptyDraftClient());
    } catch {
      setDraft(emptyDraftClient());
    }
  }, [casa]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [mensajes, enviando]);

  function persistDraft(next: PlanDraft) {
    setDraft(next);
    try {
      localStorage.setItem(DRAFT_KEY(casa), JSON.stringify(next));
    } catch {
      /* el borrador vive en memoria si el navegador no deja guardar */
    }
  }

  async function hablarConIa(texto: string, fuenteImportada: PlanFuente | null) {
    const token = getSessionToken();
    if (!token || enviando) return;
    setMensajes((m) => [...m, { rol: "user", texto }]);
    setEnviando(true);
    try {
      const res = await planChatFn({
        data: { token, mensaje: texto, draft, fuenteImportada, tzOffsetMin, casa },
      });
      if (!res.ok) {
        toast.error(res.error);
        setMensajes((m) => [...m, { rol: "ia", texto: `Algo falló: ${res.error}` }]);
        return;
      }
      persistDraft(res.draft as PlanDraft);
      setMensajes((m) => [...m, { rol: "ia", texto: res.respuesta }]);
    } finally {
      setEnviando(false);
    }
  }

  async function enviar() {
    const texto = input.trim();
    if (!texto || enviando) return;
    setInput("");
    let fuenteImportada: PlanFuente | null = null;
    const urlMatch = texto.match(/https?:\/\/[^\s)]+/i);
    if (urlMatch) {
      try {
        const meta = await fetchMetadataFromLink(urlMatch[0]);
        fuenteImportada = fuenteDesdeMeta(meta);
      } catch {
        fuenteImportada = { tipo: "link", url: urlMatch[0], mediaTipo: "texto" };
      }
    }
    await hablarConIa(texto, fuenteImportada);
  }

  async function asignarLinkDeCabina(semana: number) {
    if (!sourceMeta || enviando) return;
    await hablarConIa(
      `este link lo quiero la semana ${semana}`,
      fuenteDesdeMeta(sourceMeta),
    );
  }

  const totalSlots = draft.semanas.reduce((acc, w) => acc + w.slots.length, 0);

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
            texto: `Plan programado: ${res.programados} post(s) saldrán solos en sus días y horas. Están aquí abajo, en «Ya programados», y puedes cancelarlos ahí.`,
          },
        ]);
      }
      setPanel((p) => (p ? { ...p, programados: res.programadosLista } : p));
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
  }

  const programadosVisibles = (panel?.programados ?? []).filter((p) => p.casa === casa);

  return (
    <div className="mt-8">
      <div className="mb-1 flex items-center gap-2">
        <Sparkles className="h-5 w-5 text-primary" />
        <h2 className="text-xl font-bold">Tu plan del mes con IA</h2>
      </div>
      <p className="mb-4 max-w-3xl text-sm text-muted-foreground">
        Todo parte del link: el que analices en el Paso 1 mándalo a la semana que quieras, y la IA
        arma las publicaciones de todo el mes — días, horas y textos — para que salgan solas por la
        Red PubliVende.
      </p>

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

      {/* El link de la Cabina → a una semana */}
      <Card className="mb-4 p-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Link2 className="h-4 w-4 text-primary" /> Link analizado en la Cabina
        </div>
        {sourceMeta ? (
          <>
            <p className="mt-1.5 line-clamp-2 text-sm text-muted-foreground">
              {sourceMeta.title || sourceMeta.originalCaption || sourceMeta.url}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Mandarlo a:</span>
              {[1, 2, 3, 4].map((n) => (
                <Button
                  key={n}
                  size="sm"
                  variant="outline"
                  disabled={enviando}
                  onClick={() => asignarLinkDeCabina(n)}
                >
                  Semana {n}
                </Button>
              ))}
            </div>
          </>
        ) : (
          <p className="mt-1.5 text-sm text-muted-foreground">
            Pega y analiza un link en el Paso 1 y aparecerá aquí listo para mandarlo a una semana —
            o pégalo directamente en el chat de abajo.
          </p>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        {/* Chat con la IA */}
        <Card className="flex min-h-[420px] flex-col p-0">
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
            {enviando && (
              <div className="flex gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <Bot className="h-4 w-4" />
                </div>
                <div className="rounded-2xl bg-muted/60 px-3.5 py-2.5 text-sm text-muted-foreground">
                  Estoy armando esa semana…
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>
          <div className="flex gap-2 border-t p-3">
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && enviar()}
              placeholder="«el mismo la semana 2», «quita la semana 3», «propón la semana 4»…"
              disabled={enviando}
            />
            <Button onClick={enviar} disabled={enviando || !input.trim()} className="gap-1.5">
              <Send className="h-4 w-4" /> Enviar
            </Button>
          </div>
        </Card>

        {/* Semanas + programados */}
        <div className="space-y-4">
          <Card className="p-4">
            <h3 className="mb-3 flex items-center gap-2 font-semibold">
              <CalendarClock className="h-4 w-4 text-primary" /> Las 4 semanas
            </h3>
            <div className="space-y-3">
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
                        Nivel {w.nivel} · alcance potencial{" "}
                        <strong>
                          {fmtAlcance(w.alcanceMin)}–{fmtAlcance(w.alcanceMax)}
                        </strong>{" "}
                        personas
                      </p>
                      <ul className="mt-1.5 space-y-1">
                        {w.slots.map((s, i) => (
                          <li key={i} className="text-xs text-muted-foreground">
                            • {fmtFecha(s.fecha)} — {s.redes.join(", ")}
                          </li>
                        ))}
                      </ul>
                      {w.nota && <p className="mt-1.5 text-xs text-amber-600">{w.nota}</p>}
                    </>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Mándale el link de la Cabina o pídesela en el chat.
                    </p>
                  )}
                </div>
              ))}
            </div>
            <Button
              className="mt-4 w-full"
              disabled={totalSlots === 0 || programando}
              onClick={programar}
            >
              {programando
                ? "Programando…"
                : `Programar plan (${totalSlots} post${totalSlots === 1 ? "" : "s"})`}
            </Button>
            {!casa && panel && panel.quota.limite !== null && (
              <p className="mt-2 text-center text-xs text-muted-foreground">
                Tu plan {panel.plan}: {Math.max(0, panel.quota.limite - panel.quota.usados)}{" "}
                compartida(s) disponible(s) — cada post programado usa una.
              </p>
            )}
            {casa && (
              <p className="mt-2 text-center text-xs text-muted-foreground">
                Modo casa: contenido propio para crecer las cuentas oficiales, sin cuota.
              </p>
            )}
          </Card>

          <Card className="p-4">
            <h3 className="mb-3 font-semibold">Ya programados</h3>
            {programadosVisibles.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nada programado todavía. Arma una semana y pulsa «Programar plan».
              </p>
            ) : (
              <ul className="space-y-2.5">
                {programadosVisibles.map((p) => (
                  <li key={p.id} className="rounded-xl border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium">
                          Semana {p.semana} · {p.fecha ? fmtFecha(p.fecha) : "sin fecha"}
                        </p>
                        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{p.copy}</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {nichoLabel(p.nicho)} · {p.redes.join(", ")} · alcance potencial{" "}
                          {fmtAlcance(p.alcanceMin)}–{fmtAlcance(p.alcanceMax)}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1.5">
                        <Badge
                          variant={
                            p.estado === "publicado"
                              ? "default"
                              : p.estado === "error"
                                ? "destructive"
                                : "secondary"
                          }
                        >
                          {p.estado}
                        </Badge>
                        {p.estado === "programado" && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-6 w-6"
                            onClick={() => cancelar(p)}
                            title="Cancelar (devuelve la compartida)"
                          >
                            <X className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
