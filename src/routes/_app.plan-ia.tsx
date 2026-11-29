import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Bot, User, Send, Sparkles, CalendarClock, X, RefreshCw, Home, Briefcase,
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
import { fetchMetadataFromLink } from "@/services/import/fetchMetadata";
import { NICHO_CATALOG } from "@/services/import/inferNiche";
import type { PlanDraft, PlanFuente, PlanWeek } from "@/server/planner/engine";

export const Route = createFileRoute("/_app/plan-ia")({
  component: PlanIaPage,
});

/**
 * [PLAN IA — 2026-11-29] La pantalla de la IA: el usuario arma su plan de
 * difusión por semanas (1-4) conversando. Pega un link y dice la semana;
 * la IA clasifica, estima alcance, escribe los copies y muestra el plan;
 * con «Programar plan» los posts quedan programados y salen solos.
 * Función de la plataforma para todos los usuarios (cada post consume una
 * compartida de su plan); el admin tiene además el modo «casa».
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

export default function PlanIaPage() {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [errorPanel, setErrorPanel] = useState<string | null>(null);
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
    if (!res.ok) {
      setErrorPanel(res.error);
      return;
    }
    setPanel(res);
    if (mensajes.length === 0) {
      const restantes =
        res.quota.limite === null ? null : Math.max(0, res.quota.limite - res.quota.usados);
      const saludo =
        `Hola, soy la IA de PubliVende. Pégame un link y dime la semana: «este link lo quiero la semana 1». ` +
        `Puedo repetir el mismo link en otra semana, trabajar un tema, o proponer yo el contenido.` +
        (res.aprendizaje.resumen ? ` ${res.aprendizaje.resumen}` : "") +
        (restantes !== null
          ? ` Tu plan ${res.plan} tiene ${restantes} compartida(s) disponible(s).`
          : "");
      setMensajes([{ rol: "ia", texto: saludo }]);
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

  async function enviar() {
    const texto = input.trim();
    if (!texto || enviando) return;
    const token = getSessionToken();
    if (!token) return;
    setInput("");
    setMensajes((m) => [...m, { rol: "user", texto }]);
    setEnviando(true);
    try {
      let fuenteImportada: PlanFuente | null = null;
      const urlMatch = texto.match(/https?:\/\/[^\s)]+/i);
      if (urlMatch) {
        try {
          const meta = await fetchMetadataFromLink(urlMatch[0]);
          fuenteImportada = {
            tipo: "link",
            url: meta.url,
            titulo: meta.title,
            texto: meta.originalCaption || meta.linkDescription || "",
            imagen: meta.mediaType !== "video" && meta.mediaUrl ? meta.mediaUrl : undefined,
            video: meta.mediaType === "video" ? meta.mediaUrl : undefined,
            mediaTipo: meta.mediaType === "video" ? "video" : meta.mediaUrl ? "imagen" : "texto",
          };
        } catch {
          fuenteImportada = { tipo: "link", url: urlMatch[0], mediaTipo: "texto" };
        }
      }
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
            texto: `Plan programado: ${res.programados} post(s) saldrán solos en sus días y horas. Puedes verlos y cancelarlos aquí al lado, en «Ya programados».`,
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
    <div className="mx-auto w-full max-w-6xl px-4 py-6">
      <div className="mb-1 flex items-center gap-2">
        <Sparkles className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold">Plan con la IA</h1>
      </div>
      <p className="mb-5 max-w-3xl text-sm text-muted-foreground">
        Arma tu difusión por semanas hablando con la IA: pégame un link y dime la semana, y ella
        clasifica, estima el alcance, escribe los copies y lo deja programado para que salga solo
        por las cuentas oficiales de PubliVende.
      </p>

      {errorPanel && (
        <Card className="mb-4 border-destructive/40 p-4 text-sm text-destructive">{errorPanel}</Card>
      )}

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

      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        {/* Chat */}
        <Card className="flex min-h-[540px] flex-col p-0">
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
              placeholder="Pega un link y dime: «este link lo quiero la semana 1»"
              disabled={enviando}
            />
            <Button onClick={enviar} disabled={enviando || !input.trim()} className="gap-1.5">
              <Send className="h-4 w-4" /> Enviar
            </Button>
          </div>
        </Card>

        {/* Plan + programados */}
        <div className="space-y-4">
          <Card className="p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 font-semibold">
                <CalendarClock className="h-4 w-4 text-primary" /> Tu plan por semanas
              </h2>
              <Button size="sm" variant="ghost" onClick={loadPanel} className="gap-1.5">
                <RefreshCw className="h-3.5 w-3.5" /> Actualizar
              </Button>
            </div>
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
                      Pídela en el chat: un link, un tema o «propón la semana {w.semana}».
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
            <h2 className="mb-3 font-semibold">Ya programados</h2>
            {programadosVisibles.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nada programado todavía. Arma una semana en el chat y pulsa «Programar plan».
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
