import { queryOptions, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { z } from "zod";
import { getDemandasByCondominio } from "@/lib/notion.functions";
import {
  getCondominiosRegistry,
  getHistoricoSemana,
  getSemanasDisponiveis,
} from "@/lib/sheets.functions";
import {
  applyFilters,
  brToIso,
  currentWeekNumber,
  isAtrasada,
  isFechada,
  splitLista,
  statusBucket,
  temPrioridade,
  temResponsavel,
  temSetor,
  uniqueSorted,
  weekRange,
  SEMANA_TODAS,
  type Filters,
} from "@/lib/report-utils";
import { Masthead } from "@/components/report/Masthead";
import { ReportHeader } from "@/components/report/ReportHeader";
import { KpiCards } from "@/components/report/KpiCards";
import { Charts } from "@/components/report/Charts";
import { ResumoExecutivo } from "@/components/report/ResumoExecutivo";
import { DemandaSectionTable } from "@/components/report/DemandaSectionTable";
import { GlobalFilters } from "@/components/report/GlobalFilters";
import { pageMeta } from "@/lib/page-meta";
import { ehRoboDePreview } from "@/lib/auth.functions";

const demandasQueryOptions = (slug: string) =>
  queryOptions({
    queryKey: ["notion", "demandas", slug],
    queryFn: () => getDemandasByCondominio({ data: { slug } }),
    staleTime: 60_000,
  });

const historicoQueryOptions = (slug: string, semanaInicio: string) =>
  queryOptions({
    queryKey: ["sheets", "historico", slug, semanaInicio],
    queryFn: () => getHistoricoSemana({ data: { semanaInicio, condominioSlug: slug } }),
    staleTime: 60_000,
  });

const semanasQueryOptions = (slug: string) =>
  queryOptions({
    queryKey: ["sheets", "semanas", slug],
    queryFn: () => getSemanasDisponiveis({ data: { condominioSlug: slug } }),
    staleTime: 60_000,
  });

// Fica como string crua (dd-mm-aaaa, "todas" ou "") no estado de busca — não
// converte para ISO aqui. Se convertesse aqui, o TanStack Router serializaria o
// valor JÁ TRANSFORMADO de volta na URL, trocando "27-12-2025" por "2025-12-27"
// (formato que o próprio schema rejeitaria numa próxima validação, quebrando a
// página). A conversão pra ISO acontece só no ponto de uso, com `brToIso`.
const dateBrOrTodas = z
  .string()
  .optional()
  .default("")
  .refine(
    (v) => v === "" || v === SEMANA_TODAS || /^\d{2}-\d{2}-\d{4}$/.test(v),
    "formato esperado dd-mm-aaaa",
  );

const searchSchema = z.object({
  semanainicio: dateBrOrTodas,
  semanafim: dateBrOrTodas,
  responsavel: z.string().optional().default(""),
  status: z.string().optional().default(""),
  situacaoPrazo: z.string().optional().default(""),
});

export const Route = createFileRoute("/$condominio")({
  validateSearch: (s) => searchSchema.parse(s),
  loader: async ({ context, params }) => {
    // Robô de preview de link (WhatsApp etc.): só precisa do <head>. Responde
    // na hora com o nome vindo da planilha índice e pré-preenche o cache com
    // lista vazia — sem isso o SSR esperava o Notion terminar (3 a 8s) e o
    // robô desistia, mostrando só o domínio (La Perle, 2026-12-14). Só roda
    // no servidor; navegação normal no navegador segue o caminho abaixo.
    if (typeof window === "undefined" && (await ehRoboDePreview())) {
      const registro = await getCondominiosRegistry().catch(() => null);
      const nome = registro?.data.find((r) => r.id === params.condominio)?.condominio ?? null;
      // updatedAt: 0 = já nasce "velho": se um navegador de verdade cair aqui
      // (sem Sec-Fetch-Mode), refaz a consulta ao hidratar em vez de mostrar
      // a lista vazia por 60s.
      context.queryClient.setQueryData(
        demandasQueryOptions(params.condominio).queryKey,
        { data: [], error: null, condominio: nome },
        { updatedAt: 0 },
      );
      return { condominio: nome };
    }
    // O título do preview de link (WhatsApp etc.) não pode depender do Notion
    // responder rápido: robô de preview desiste em poucos segundos e mostra
    // só o domínio (aconteceu com La Perle em 2026-10-27). Espera os dados
    // até 3s; passou disso (ou deu erro), o nome vem da planilha índice —
    // que vale pra qualquer condomínio, inclusive os novos.
    const dados = context.queryClient.ensureQueryData(demandasQueryOptions(params.condominio));
    const rapido = await Promise.race([
      dados.then((r) => r.condominio).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    if (rapido) return { condominio: rapido };
    const registro = await getCondominiosRegistry().catch(() => null);
    const nome = registro?.data.find((r) => r.id === params.condominio)?.condominio;
    return { condominio: nome ?? null };
  },
  head: ({ loaderData }) => {
    const nome = loaderData?.condominio ?? "Condomínio";
    return {
      meta: pageMeta(
        `Relatório Semanal — ${nome}`,
        `Relatório semanal de demandas do condomínio ${nome}, com KPIs, gráficos e detalhamento em tempo real via Notion.`,
      ),
    };
  },
  component: ReportPage,
});

function ReportPage() {
  const { condominio: slug } = Route.useParams();
  const { data: result } = useSuspenseQuery(demandasQueryOptions(slug));
  const search = Route.useSearch();
  const filters: Filters = useMemo(
    () => ({
      responsavel: splitLista(search.responsavel),
      status: search.status,
      situacaoPrazo: search.situacaoPrazo,
    }),
    [search.responsavel, search.status, search.situacaoPrazo],
  );

  const allRows = result.data;
  const condominioLabel = result.condominio ?? slug;

  const isTodas = search.semanainicio === SEMANA_TODAS;
  const currentWeekN = useMemo(() => currentWeekNumber(), []);
  const currentRange = useMemo(() => weekRange(currentWeekN), [currentWeekN]);
  const resolvedStart = isTodas
    ? null
    : search.semanainicio
      ? brToIso(search.semanainicio)
      : currentRange.start;
  const resolvedEnd = isTodas
    ? null
    : search.semanafim
      ? brToIso(search.semanafim)
      : currentRange.end;

  const historicoQuery = useQuery({
    ...historicoQueryOptions(slug, resolvedStart ?? ""),
    enabled: !!resolvedStart,
  });

  const semanasQuery = useQuery(semanasQueryOptions(slug));

  // O dropdown só deve oferecer semanas que já têm fotografia na planilha —
  // exceto a semana atual (calculada pela âncora), que sempre entra na lista
  // mesmo sem fotografia ainda, pra sempre haver uma opção "selecionada" no
  // primeiro acesso (antes da captura de sexta-feira).
  const weekOptions = useMemo(() => {
    const list = semanasQuery.data ?? [];
    if (list.some((w) => w.n === currentWeekN)) return list;
    return [...list, { n: currentWeekN, ...currentRange }].sort((a, b) => a.n - b.n);
  }, [semanasQuery.data, currentWeekN, currentRange]);

  // Enquanto uma semana recém-selecionada ainda está sendo buscada na
  // planilha (chave de query nova, sem dado em cache), mostra um estado de
  // carregamento em vez de piscar os dados ao vivo da semana anterior.
  const isLoadingFoto = historicoQuery.isLoading;
  const usaFotografia = !isTodas && (historicoQuery.data?.data.length ?? 0) > 0;
  const baseRows = useMemo(
    () => (isLoadingFoto ? [] : usaFotografia ? historicoQuery.data!.data : allRows),
    [isLoadingFoto, usaFotografia, historicoQuery.data, allRows],
  );

  const responsaveis = useMemo(
    () => uniqueSorted(allRows.flatMap((r) => splitLista(r.responsavel))),
    [allRows],
  );
  const statuses = useMemo(() => uniqueSorted(allRows.map((r) => r.status)), [allRows]);
  const situacoesPrazo = useMemo(
    () => uniqueSorted(allRows.map((r) => r.situacaoPrazo ?? "")),
    [allRows],
  );

  const filtered = useMemo(() => applyFilters(baseRows, filters), [baseRows, filters]);

  const kpis = useMemo(() => {
    let concluidas = 0;
    let canceladas = 0;
    let andamento = 0;
    let pendentes = 0;
    let urgentes = 0;
    let atrasadas = 0;
    filtered.forEach((r) => {
      const b = statusBucket(r.status);
      if (b === "concluido") concluidas += 1;
      else if (b === "cancelado") canceladas += 1;
      else if (b === "andamento") andamento += 1;
      else pendentes += 1;
      if (temPrioridade(r.prioridade, "Urgente") && !isFechada(r.status)) urgentes += 1;
      if (isAtrasada(r.situacaoPrazo) && !isFechada(r.status)) atrasadas += 1;
    });
    return {
      total: filtered.length,
      concluidas,
      canceladas,
      andamento,
      pendentes,
      urgentes,
      atrasadas,
    };
  }, [filtered]);

  const altas = useMemo(
    () =>
      filtered.filter((r) => temPrioridade(r.prioridade, "Alta") && !isFechada(r.status)).length,
    [filtered],
  );

  const abertas = useMemo(() => filtered.filter((r) => !isFechada(r.status)), [filtered]);
  const prioritarias = useMemo(
    () =>
      abertas.filter(
        (r) => temPrioridade(r.prioridade, "Urgente") || temPrioridade(r.prioridade, "Alta"),
      ),
    [abertas],
  );
  const operacionais = useMemo(
    () =>
      abertas.filter(
        (r) => !temPrioridade(r.prioridade, "Urgente") && !temPrioridade(r.prioridade, "Alta"),
      ),
    [abertas],
  );
  const concluidasRows = useMemo(
    () => filtered.filter((r) => statusBucket(r.status) === "concluido"),
    [filtered],
  );
  const construtora = useMemo(
    () =>
      filtered.filter(
        (r) => temResponsavel(r.responsavel, "Construtora") || temSetor(r.area, "Construtora"),
      ),
    [filtered],
  );

  const dataUltimaEdicaoLive = useMemo(() => {
    if (allRows.length === 0) return null;
    return allRows.reduce(
      (max, r) => (r.dataUltimaEdicao > max ? r.dataUltimaEdicao : max),
      allRows[0].dataUltimaEdicao,
    );
  }, [allRows]);

  const referencia = usaFotografia
    ? (historicoQuery.data?.capturadoEm ?? null)
    : dataUltimaEdicaoLive;

  const descricao = `Este follow-up apresenta a leitura consolidada das tarefas do ${condominioLabel}, com foco em tarefa, data de criação, status e última atualização registrada. Foram consideradas ${kpis.total} tarefa${kpis.total === 1 ? "" : "s"} no total; o detalhamento abaixo organiza as tarefas em aberto por prioridade, com as concluídas numa seção própria.`;

  return (
    <main className="bg-background min-h-screen">
      <div className="mx-auto max-w-7xl space-y-5 px-4 py-6 md:px-8 md:py-10">
        {result.error && (
          <div className="border-destructive/40 bg-destructive/10 text-destructive flex items-start gap-3 rounded-xl border p-4">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="text-sm">
              <p className="font-medium">Não foi possível carregar os dados do Notion.</p>
              <p className="mt-1 text-xs opacity-80">{result.error}</p>
              <p className="mt-1 text-xs opacity-80">
                Verifique se a database foi compartilhada com a integração no Notion.
              </p>
            </div>
          </div>
        )}

        <Masthead condominio={condominioLabel} />

        <ReportHeader
          condominio={condominioLabel}
          semanaInicio={resolvedStart}
          semanaFim={resolvedEnd}
          referencia={referencia}
          descricao={descricao}
          congelado={usaFotografia}
        />

        <GlobalFilters
          search={search}
          weekOptions={weekOptions}
          responsaveis={responsaveis}
          statuses={statuses}
          situacoesPrazo={situacoesPrazo}
        />

        {isLoadingFoto ? (
          <div className="bg-card text-muted-foreground flex flex-col items-center justify-center gap-3 rounded-xl border py-16">
            <Loader2 className="h-6 w-6 animate-spin" />
            <p className="text-sm">Carregando fotografia da semana selecionada…</p>
          </div>
        ) : (
          <>
            <KpiCards {...kpis} />

            <Charts rows={filtered} />

            <ResumoExecutivo
              emMovimento={kpis.andamento + kpis.pendentes}
              urgentes={kpis.urgentes}
              altas={altas}
              atrasadas={kpis.atrasadas}
            />

            <DemandaSectionTable
              title="Tarefas em Aberto - Prioridade Urgente e Alta"
              description="Detalhamento das tarefas que exigem acompanhamento mais próximo. As tarefas concluídas não foram detalhadas nesta seção."
              rows={prioritarias}
            />

            <DemandaSectionTable
              title="Tarefas em Aberto - Acompanhamento Operacional"
              description="Demais tarefas em andamento, não iniciadas, agendadas ou aguardando providências."
              rows={operacionais}
            />

            <DemandaSectionTable
              title="Tarefas Concluídas"
              description="Tarefas já concluídas, de todas as prioridades."
              rows={concluidasRows}
            />

            {construtora.length > 0 && (
              <DemandaSectionTable
                title="Tarefas da Construtora"
                description="Tarefas cuja responsabilidade é da Construtora."
                rows={construtora}
              />
            )}
          </>
        )}

        <footer className="border-brand-border flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-xs">
          <span className="text-muted-foreground">
            Equipe Síndicas Profissionais | Follow-up Semanal
          </span>
          <span className="text-muted-foreground">
            {usaFotografia
              ? "Dados congelados na fotografia semanal (Google Sheets)."
              : "Dados consumidos em tempo real via Notion API."}
          </span>
        </footer>
      </div>
    </main>
  );
}
