import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Check, Copy, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { CATEGORIAS_PROMPTS, totalPrompts, type PromptCasa } from "@/lib/prompts-casa";

export const Route = createFileRoute("/_app/prompts")({ component: Prompts });

/**
 * [PROMPTS DE LA CASA — 2026-12-03]
 * Biblioteca de prompts profesionales por servicio o producto.
 * Se elige la categoria en la lista desplegable y cada prompt se
 * copia con un toque para pegarlo en el IDE creador de proyectos
 * (EditCoreAI, Cursor u otro).
 */

function TarjetaPrompt({ prompt }: { prompt: PromptCasa }) {
  const [copiado, setCopiado] = useState(false);
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(prompt.texto);
      setCopiado(true);
      toast.success("Prompt copiado: pégalo en tu IDE");
      setTimeout(() => setCopiado(false), 2000);
    } catch {
      toast.error("No se pudo copiar; selecciona el texto y cópialo a mano");
    }
  };
  return (
    <Card className="p-5 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold leading-snug">{prompt.titulo}</h3>
          <p className="text-xs text-muted-foreground mt-0.5">{prompt.uso}</p>
        </div>
        <Button size="sm" onClick={() => void copiar()} className="gap-1.5 shrink-0">
          {copiado ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copiado ? "Copiado" : "Copiar"}
        </Button>
      </div>
      <pre className="whitespace-pre-wrap text-xs leading-relaxed bg-muted rounded-lg p-3 max-h-56 overflow-y-auto font-sans">
        {prompt.texto}
      </pre>
    </Card>
  );
}

function Prompts() {
  const [categoriaId, setCategoriaId] = useState(CATEGORIAS_PROMPTS[0].id);
  const categoria = useMemo(
    () => CATEGORIAS_PROMPTS.find((c) => c.id === categoriaId) ?? CATEGORIAS_PROMPTS[0],
    [categoriaId],
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-primary" /> Prompts de la Casa
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {totalPrompts()} prompts profesionales para crear proyectos, escritos por la casa. Elige el servicio o
          producto, copia el prompt y pégalo en tu IDE creador de proyectos (EditCoreAI, Cursor u otro): el proyecto
          nace completo.
        </p>
      </div>

      <div className="flex items-center gap-2">
        <label htmlFor="categoria-prompts" className="text-sm font-medium shrink-0">
          Servicio o producto:
        </label>
        <select
          id="categoria-prompts"
          value={categoriaId}
          onChange={(e) => setCategoriaId(e.target.value)}
          className="h-9 rounded-md border bg-background px-2 text-sm"
        >
          {CATEGORIAS_PROMPTS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nombre} ({c.prompts.length})
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {categoria.prompts.map((p) => (
          <TarjetaPrompt key={p.titulo} prompt={p} />
        ))}
      </div>
    </div>
  );
}
