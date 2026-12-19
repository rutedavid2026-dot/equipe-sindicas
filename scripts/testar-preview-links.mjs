#!/usr/bin/env node
// Garante que TODO condomínio da planilha índice tem preview de link (título,
// descrição e imagem) para os tipos de robô que geram preview: WhatsApp,
// cliente "genérico" sem Sec-Fetch-Mode (preview gerado pelo celular de quem
// envia) e Telegram — e que a resposta vem rápido (robô desiste em poucos
// segundos). Sai com código != 0 se qualquer um falhar.
//
// Uso: [SITE=https://equipesindicas.lovable.app] node scripts/testar-preview-links.mjs

const SITE = process.env.SITE || "https://equipesindicas.lovable.app";
const SPREADSHEET_ID = process.env.REGISTRY_SPREADSHEET_ID || "1fEkPgTf6oGYknWEP6zzi8eyBTpoDDQR0goJg1D_Wed0";
const LIMITE_S = 5;
const CLIENTES = {
  whatsapp: "WhatsApp/2.23.20.0 A",
  generico: "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36",
  telegram: "TelegramBot (like TwitterBot)",
};

async function slugs() {
  const url = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq?tqx=out:csv&sheet=_configuracao`;
  const linhas = (await (await fetch(url)).text()).split("\n").slice(1);
  return linhas
    .map((l) => [...l.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]))
    .filter((c) => c[0] && c[3])
    .map((c) => ({ nome: c[0], slug: c[3] }));
}

async function checar(slug, ua) {
  const ini = Date.now();
  const res = await fetch(`${SITE}/${slug}?semanainicio=01-01-2030&semanafim=07-01-2030`, {
    headers: { "User-Agent": ua },
    redirect: "follow",
    signal: AbortSignal.timeout(20000),
  });
  const html = await res.text();
  const seg = (Date.now() - ini) / 1000;
  const problemas = [];
  if (!res.ok) problemas.push(`HTTP ${res.status}`);
  if (!/<title>Relatório Semanal — [^<]+<\/title>/.test(html)) problemas.push("sem título 'Relatório Semanal — …'");
  if (!/property="og:description"/.test(html)) problemas.push("sem og:description");
  if (!/property="og:image"/.test(html)) problemas.push("sem og:image");
  if (/<title>Relatório Semanal — Condomínio<\/title>/.test(html)) problemas.push("nome genérico (não achou o condomínio)");
  if (seg > LIMITE_S) problemas.push(`lento (${seg.toFixed(1)}s > ${LIMITE_S}s)`);
  return { seg, problemas };
}

let falhas = 0;
const lista = await slugs();
for (const { nome, slug } of lista) {
  for (const [cliente, ua] of Object.entries(CLIENTES)) {
    let r;
    try {
      r = await checar(slug, ua);
    } catch (e) {
      r = { seg: 0, problemas: [String(e.message ?? e)] };
    }
    if (r.problemas.length) {
      falhas++;
      console.log(`[FALHOU] ${nome} (${slug}) / ${cliente}: ${r.problemas.join("; ")}`);
    }
  }
}
console.log(`${lista.length} condomínios x ${Object.keys(CLIENTES).length} clientes — ${falhas} falha(s).`);
if (falhas) process.exitCode = 1;
