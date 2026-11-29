import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Megaphone, Sparkles, RefreshCw, CalendarClock, Users, X, Bot, User,
} from "lucide-react";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { getSessionToken } from "@/lib/production/session";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  cancelCampaignPostFn,
  createCampaignFn,
  getCampaignPanel,
  previewReach,
} from "@/lib/api/campaign.functions";
import { NICHO_CATALOG } from "@/services/import/inferNiche";

export const Route = createFileRoute("/_app/campana")({
  beforeLoad: requirePlatformAdmin,
  component: CampanaPage,
});

/**
 * [CAMPAÑA INTERNA DE PUBLIVENDE — 2026-11-28]
 * Área del super admin para programar varias publicaciones PROPIAS de la
 * casa: la IA escribe cada post (gancho + hashtags), con nivel de
 * compartida y alcance potencial estimado visible, y la cola completa de
 * lo que saldrá en las cuentas oficiales (Campaña + Operador IA).
 */

type Panel = Extract<Awaited<ReturnType<typeof getCampaignPanel>>, { ok: true }>;
type QueueEntry = Panel["proximos"][number];

const NIVELES = [
  { id: "local", label: "Local" },
  { id: "estatal", label: "Estatal" },
  { id: "nacional", label: "Nacional" },
  { id: "global", label: "Global" },
] as const;

type Nivel = (typeof NIVELES)[number]["id"];

const RED_LABEL: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
};

const ESTADO_STYLE: Record<string, string> = {
  programado: "bg-amber-50 text-amber-800 border-amber-300",
  publicado: "bg-emerald-50 text-emerald-800 border-emerald-300",
  error: "bg-red-50 text-red-800 border-red-300",
  borrador: "bg-slate-50 text-slate-700 border-slate-300",
};

function fechaCorta(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("es-MX", {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
  });
}

function formatPersonas(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} mil`;
  return `${n}`;
}

function buildFechas(startDate: string, hora: string, count: number): string[] {
  const [y, m, d] = startDate.split("-").map(Number);
  const [hh, mm] = hora.split(":").map(Number);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(new Date(y, m - 1, d + i, hh, mm, 0, 0).toISOString());
  }
  return out;
}

function defaultStartDate(): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

function CampanaPage() {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [nicho, setNicho] = useState<string>("general");
  const [tema, setTema] = useState("");
  const [nivel, setNivel] = useState<Nivel>("nacional");
  const [ciudad, setCiudad] = useState("");
  const [estado, setEstado] = useState("");
  const [redes, setRedes] = useState<string[]>(["facebook"]);
  const [imagenUrl, setImagenUrl] = useState("");
  const [cantidad, setCantidad] = useState(7);
  const [fechaInicio, setFechaInicio] = useState(defaultStartDate());
  const [hora, setHora] = useState("10:00");
  const [alcance, setAlcance] = useState<{ min: number; max: number; comunidades: number } | null>(null);
  const [creando, setCreando] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);

  async function cargar() {
    const token = getSessionToken();
    if (!token) return;
    const res = await getCampaignPanel({ data: { token } });
    if (res.ok) {
      setPanel(res);
      if (res.ciudad && !ciudad) setCiudad(res.ciudad);
    } else {
      toast.error(res.error);
    }
  }

  useEffect(() => {
    void cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const token = getSessionToken();
    if (!token) return;
    let vivo = true;
    previewReach({
      data: {
        token,
        nicho: nicho as (typeof NICHO_CATALOG)[number]["id"] | "general",
        nivel,
        ciudad,
        estado,
      },
    }).then((res) => {
      if (vivo && res.ok) setAlcance({ min: res.min, max: res.max, comunidades: res.comunidades });
    });
    return () => {
      vivo = false;
    };
  }, [nicho, nivel, ciudad, estado]);

  function toggleRed(red: string, disabled: boolean) {
    if (disabled) return;
    setRedes((prev) => (prev.includes(red) ? prev.filter((r) => r !== red) : [...prev, red]));
  }

  async function crear() {
    const token = getSessionToken();
    if (!token) return;
    if (!redes.length) return toast.error("Elige al menos una red");
    const fechas = buildFechas(fechaInicio, hora, cantidad);
    if (new Date(fechas[0]).getTime() < Date.now()) {
      toast.warning("La primera fecha ya pasó: ese post saldrá en los próximos minutos");
    }
    setCreando(true);
    try {
      const res = await createCampaignFn({
        data: {
          token,
          nicho: nicho as (typeof NICHO_CATALOG)[number]["id"] | "general",
          tema: tema.trim() || undefined,
          nivel,
          redes: redes as Array<"facebook" | "instagram" | "tiktok" | "youtube">,
          imagenUrl: imagenUrl.trim() || undefined,
          fechas,
          ciudad,
          estado,
        },
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(
        `${res.creados} post(s) programados · alcance potencial ${formatPersonas(res.alcance.min)} – ${formatPersonas(res.alcance.max)} personas`,
      );
      for (const f of res.fallos) {
        toast.error(`No se programó el de ${fechaCorta(f.fechaProgramada)}: ${f.motivo}`);
      }
      await cargar();
    } finally {
      setCreando(false);
    }
  }

  async function cancelar(id: string) {
    const token = getSessionToken();
    if (!token) return;
    const res = await cancelCampaignPostFn({ data: { token, id } });
    if (res.ok) {
      toast.success("Post desprogramado (quedó en borrador)");
      setConfirmCancel(null);
      await cargar();
    } else {
      toast.error(res.error);
    }
  }

  const canales = panel?.channels ?? [];
  const canalPorRed = new Map(canales.map((c) => [c.red, c]));

  return (
    <div className="p-4 md:p-6 space-y-5 max-w-6xl mx-auto">
      <div>
        <h1 className="text-xl font-bold flex items-center gap-2">
          <Megaphone className="w-5 h-5 text-primary" /> Campaña interna
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Publicaciones propias para crecer las cuentas oficiales de PubliVende: la IA escribe cada
          post con gancho y hashtags de su nicho, tú eliges nivel y días, y el sistema los publica
          solo a su hora.
        </p>
      </div>

      <Card className="p-5 space-y-4">
        <h2 className="text-sm font-semibold flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-primary" /> Programar campaña con IA
        </h2>

        <div className="grid md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label>Nicho de la campaña</Label>
            <select
              value={nicho}
              onChange={(e) => setNicho(e.target.value)}
              className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="general">General (todos los giros)</option>
              {NICHO_CATALOG.map((n) => (
                <option key={n.id} value={n.id}>{n.nombre}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label>Tema libre (opcional)</Label>
            <Input
              value={tema}
              onChange={(e) => setTema(e.target.value)}
              placeholder="Ej.: Buen Fin, apertura, consejos de temporada…"
              maxLength={300}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label>Nivel de compartida</Label>
          <div className="flex flex-wrap gap-2">
            {NIVELES.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => setNivel(n.id)}
                className={cn(
                  "px-3.5 py-1.5 rounded-full text-[13px] border transition-all",
                  nivel === n.id
                    ? "bg-primary text-primary-foreground border-primary font-semibold"
                    : "bg-background text-muted-foreground border-input hover:text-foreground",
                )}
              >
                {n.label}
              </button>
            ))}
          </div>
          {(nivel === "local" || nivel === "estatal") && (
            <div className="grid md:grid-cols-2 gap-4 pt-1">
              <div className="space-y-1.5">
                <Label>Ciudad</Label>
                <Input value={ciudad} onChange={(e) => setCiudad(e.target.value)} placeholder="Ej.: Culiacán" />
              </div>
              <div className="space-y-1.5">
                <Label>Estado</Label>
                <Input value={estado} onChange={(e) => setEstado(e.target.value)} placeholder="Ej.: Sinaloa" />
              </div>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <Label>Redes oficiales</Label>
          <div className="flex flex-wrap gap-2">
            {(["facebook", "instagram", "tiktok", "youtube"] as const).map((red) => {
              const canal = canalPorRed.get(red);
              const conImagen = imagenUrl.trim().length > 0;
              const disabled =
                !canal ||
                (red !== "facebook" && red !== "instagram") ||
                (red === "instagram" && !conImagen) ||
                (red === "facebook" && !canal?.aceptaTexto && !conImagen);
              const motivo = !canal
                ? "sin cuenta conectada"
                : red === "tiktok" || red === "youtube"
                  ? "requiere video"
                  : red === "instagram" && !conImagen
                    ? "agrega una imagen"
                    : "";
              return (
                <button
                  key={red}
                  type="button"
                  disabled={disabled}
                  onClick={() => toggleRed(red, disabled)}
                  className={cn(
                    "px-3.5 py-1.5 rounded-full text-[13px] border transition-all",
                    redes.includes(red) && !disabled
                      ? "bg-primary text-primary-foreground border-primary font-semibold"
                      : "bg-background text-muted-foreground border-input",
                    disabled && "opacity-45 cursor-not-allowed",
                  )}
                >
                  {RED_LABEL[red]}
                  {motivo && <span className="ml-1.5 text-[11px]">({motivo})</span>}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <Label>URL de imagen (opcional, habilita Instagram)</Label>
          <Input
            value={imagenUrl}
            onChange={(e) => setImagenUrl(e.target.value)}
            placeholder="https://… (una imagen para todos los posts de la campaña)"
          />
        </div>

        <div className="grid grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <Label>Posts (uno por día)</Label>
            <Input
              type="number"
              min={1}
              max={14}
              value={cantidad}
              onChange={(e) => setCantidad(Math.max(1, Math.min(14, Number(e.target.value) || 1)))}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Primer día</Label>
            <Input type="date" value={fechaInicio} onChange={(e) => setFechaInicio(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Hora (tu hora local)</Label>
            <Input type="time" value={hora} onChange={(e) => setHora(e.target.value)} />
          </div>
        </div>

        {alcance && (
          <p className="text-[13px] text-muted-foreground flex items-center gap-1.5">
            <Users className="w-4 h-4" />
            Alcance potencial estimado de cada post:{" "}
            <strong className="text-foreground">
              {formatPersonas(alcance.min)} – {formatPersonas(alcance.max)} personas
            </strong>
            · banco de {alcance.comunidades} comunidades del nicho a nivel {nivel}
          </p>
        )}

        <Button onClick={crear} disabled={creando || !panel} className="gap-2">
          <CalendarClock className="w-4 h-4" />
          {creando ? "Generando y programando…" : `Programar ${cantidad} post(s) con IA`}
        </Button>
      </Card>

      <Card className="p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Cola de publicaciones de la casa</h2>
          <Button variant="ghost" size="sm" onClick={cargar} className="gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" /> Actualizar
          </Button>
        </div>

        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
            Próximos ({panel?.proximos.length ?? 0})
          </p>
          {!panel ? (
            <p className="text-sm text-muted-foreground">Cargando…</p>
          ) : panel.proximos.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No hay posts programados. Programa la primera campaña arriba.
            </p>
          ) : (
            <div className="space-y-2">
              {panel.proximos.map((p) => (
                <QueueRow
                  key={p.id}
                  entry={p}
                  confirmCancel={confirmCancel === p.id}
                  onCancelClick={() => setConfirmCancel(p.id)}
                  onCancelConfirm={() => cancelar(p.id)}
                  onCancelAbort={() => setConfirmCancel(null)}
                />
              ))}
            </div>
          )}
        </div>

        {panel && panel.recientes.length > 0 && (
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              Publicados recientes
            </p>
            <div className="space-y-2">
              {panel.recientes.map((p) => (
                <QueueRow key={p.id} entry={p} />
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

function QueueRow({
  entry,
  confirmCancel,
  onCancelClick,
  onCancelConfirm,
  onCancelAbort,
}: {
  entry: QueueEntry;
  confirmCancel?: boolean;
  onCancelClick?: () => void;
  onCancelConfirm?: () => void;
  onCancelAbort?: () => void;
}) {
  const nichoNombre =
    NICHO_CATALOG.find((n) => n.id === entry.nicho)?.nombre ?? "General";
  return (
    <div className="border rounded-xl p-3.5 space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={cn("text-[10px]", ESTADO_STYLE[entry.estado] ?? "")}>
          {entry.estado}
        </Badge>
        <Badge variant="outline" className="text-[10px] gap-1">
          {entry.origen === "campana" ? <Megaphone className="w-3 h-3" /> : <Bot className="w-3 h-3" />}
          {entry.origen === "campana" ? "Campaña" : "Operador IA"}
        </Badge>
        <Badge variant="outline" className="text-[10px]">{nichoNombre}</Badge>
        {entry.nivel && (
          <Badge variant="outline" className="text-[10px] capitalize">{entry.nivel}</Badge>
        )}
        <Badge variant="outline" className="text-[10px]">
          {entry.fuente === "ia" ? "IA" : "Plantilla"}
        </Badge>
        <span className="text-[11px] text-muted-foreground ml-auto flex items-center gap-1">
          <User className="w-3 h-3" />
          {entry.redes.map((r) => RED_LABEL[r] ?? r).join(", ")}
        </span>
      </div>
      <p className="text-[13px] leading-snug">{entry.copy}…</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span>
          {entry.estado === "programado"
            ? `Sale: ${fechaCorta(entry.fechaProgramada)}`
            : `Publicado: ${fechaCorta(entry.fechaPublicacion)}`}
        </span>
        {entry.alcanceMin !== null && entry.alcanceMax !== null && (
          <span>
            Alcance potencial: {formatPersonas(entry.alcanceMin)} – {formatPersonas(entry.alcanceMax)} personas
          </span>
        )}
        {entry.error && <span className="text-red-600">Error: {entry.error}</span>}
        {onCancelClick && entry.estado === "programado" && (
          <span className="ml-auto">
            {confirmCancel ? (
              <span className="flex gap-1.5">
                <Button size="sm" variant="destructive" className="h-7 text-[11px]" onClick={onCancelConfirm}>
                  Confirmar cancelación
                </Button>
                <Button size="sm" variant="ghost" className="h-7 text-[11px]" onClick={onCancelAbort}>
                  Volver
                </Button>
              </span>
            ) : (
              <Button size="sm" variant="ghost" className="h-7 text-[11px] gap-1" onClick={onCancelClick}>
                <X className="w-3 h-3" /> Cancelar
              </Button>
            )}
          </span>
        )}
      </div>
    </div>
  );
}
