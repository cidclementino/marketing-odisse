// Início do Universo (Cid, 19/11): o que o hub pede ao marketing, Worker a Worker.
//
//   resumo(env, dia)            -> publicações de hoje (encaixes de cada plataforma da Estratégia + pool), atrasadas e o
//                                  Instagram do dia anterior (números fechados, 00:00–23:59 de Brasília)
//   publicar(env, alvo, dia)    -> confirma uma publicação: item do pool vira "publicado" (e a pauta do
//                                  encaixe vira "publicada"), ou uma pauta de reel vira "publicada"
//   periodo(env, de, ate)       -> KPIs do Universo (Cid, 19/11): números diários do Instagram e publicações
//                                  feitas por mês, de `de` até `ate` (AAAA-MM-DD, até 400 dias), numa chamada só
//
// As regras são as mesmas do Calendário (assets/js/pagina-calendario.js › sincronizarPauta) e os encaixes
// vêm de assets/js/grade.js, o mesmo código da página. Ligação no universo-hub: [[services]] MARKETING →
// marketing-odisse (este Worker), entrypoint "Universo".

import { encaixesNaEstrategia, normalizar, plataformaDe, plataformaDaPauta, somarDiasG } from '../assets/js/grade.js';
import { diaLocal } from './instagram.js';

async function listarPool(kv) {
  const out = [];
  let cursor;
  do {
    const pagina = await kv.list({ prefix: 'pool:', cursor });
    out.push(...(await Promise.all(pagina.keys.map((k) => kv.get(k.name, 'json')))).filter(Boolean));
    cursor = pagina.list_complete ? undefined : pagina.cursor;
  } while (cursor);
  return out;
}

const leve = (it) => ({
  id: it.id, rede: it.rede, formato: it.formato, nucleo: it.nucleo, titulo: it.titulo || it.projeto || '',
  projeto: it.projeto || '', status: it.status, dia: it.dia || '', pos: it.pos ?? null,
  miniatura: typeof it.miniatura === 'string' && it.miniatura.length < 60000 ? it.miniatura : '',
  nimagens: it.imagens?.length || 0, pasta: it.pin?.pastaNome || '',
});

/**
 * Linhas do dia, só o que ainda não foi publicado; e as contagens. Uma linha por encaixe da grade de cada
 * plataforma (item do pool, pauta ou lacuna); nas plataformas por cota, os itens agendados para o dia.
 * Cada linha traz `rede` (id da plataforma) e `plataformaNome`.
 */
export function montarDia({ est: bruta, pautas, pool, hoje }) {
  const est = normalizar(bruta, hoje);
  const encaixes = encaixesNaEstrategia(est, hoje, hoje);
  const doDia = pool.filter((x) => x.dia === hoje);
  const usados = new Set();
  const linhas = [];
  let publicadas = 0;
  const nome = (pid) => plataformaDe(est, pid)?.nome || pid;

  for (const e of encaixes) {
    if (e.pos == null) continue; // cota: os itens entram abaixo
    const pid = e.plataforma;
    const item = doDia.find((x) => x.rede === pid && x.pos === e.pos) || null;
    const pauta = pautas.find((p) => plataformaDaPauta(p) === pid && p.dia === hoje && p.pos === e.pos) || null;
    if (item) usados.add(item.id);
    const feito = item ? item.status === 'publicado' : pauta?.status === 'publicada';
    if (feito) { publicadas++; continue; }
    const base = { rede: pid, plataformaNome: nome(pid), pos: e.pos, horario: e.horario, nucleo: item?.nucleo || pauta?.nucleo || e.nucleo, encaixe: e.rotulo, formato: e.formato };
    if (item) linhas.push({ ...base, tipo: 'item', ...leve(item), plataformaNome: nome(pid), confirma: true });
    else if (pauta) linhas.push({ ...base, tipo: 'pauta', id: pauta.id, titulo: [pauta.obra, pauta.angulo].filter(Boolean).join(' — '), situacao: pauta.status, confirma: !!e.formato && e.formato !== 'post' && pauta.status === 'pronta' });
    else linhas.push({ ...base, tipo: 'lacuna', confirma: false });
  }

  // o resto do pool agendado para hoje (cotas, como os pins, e o que estiver fora dos encaixes)
  for (const it of doDia) {
    if (usados.has(it.id)) continue;
    if (it.status === 'publicado') { publicadas++; continue; }
    const p = plataformaDe(est, it.rede);
    linhas.push({ tipo: 'item', ...leve(it), plataformaNome: nome(it.rede), encaixe: p?.modo === 'cota' ? (p.formatos[0]?.nome || 'Cota do dia') : 'Fora da grade', confirma: true });
  }

  const atrasadas = pool.filter((x) => x.status === 'agendado' && x.dia && x.dia < hoje).length;
  return { linhas, publicadas, atrasadas };
}

/** Instagram do dia fechado (ontem) e do anterior, para a variação. */
export function instagramDoDia(dias, estado, hoje) {
  const ontem = somarDiasG(hoje, -1);
  const antes = somarDiasG(hoje, -2);
  const pega = (d) => {
    const x = dias?.[d];
    if (!x) return null;
    return {
      alcance: x.alcance ?? null, interacoes: x.interacoes ?? null, visitas: x.visitas ?? null,
      toques: x.toques ?? null, novos: x.seguiram ?? x.novos ?? null,
    };
  };
  return {
    dia: ontem,
    atual: pega(ontem),
    anterior: pega(antes),
    // seguidores no fim de ontem = o retrato tirado na coleta de hoje (06h17); sem ele, o último conhecido
    seguidores: dias?.[hoje]?.seguidores ?? estado?.seguidores ?? null,
    seguidoresAntes: dias?.[ontem]?.seguidores ?? null,
    ultimaColeta: estado?.ultimaColeta || null,
  };
}

export async function resumo(env, dia) {
  const kv = env.UNIVERSO;
  const hoje = /^\d{4}-\d{2}-\d{2}$/.test(dia || '') ? dia : diaLocal(Date.now());
  const [est, pautas, pool, dias, estado, token] = await Promise.all([
    kv.get('cfg:estrategia', 'json'), kv.get('cfg:pautas', 'json'), listarPool(kv),
    kv.get('ig:dias', 'json'), kv.get('ig:estado', 'json'), kv.get('ig:token', 'json'),
  ]);
  return {
    hoje,
    ...montarDia({ est: est && (est.versao === 2 || est.grade || Array.isArray(est.fases)) ? est : null, pautas: Array.isArray(pautas) ? pautas : [], pool, hoje }),
    instagram: token ? instagramDoDia(dias, estado, hoje) : null,
  };
}

/** alvo = { tipo: 'item' | 'pauta', id }. */
export async function publicar(env, alvo, dia) {
  const kv = env.UNIVERSO;
  const hoje = /^\d{4}-\d{2}-\d{2}$/.test(dia || '') ? dia : diaLocal(Date.now());
  const id = String(alvo?.id || '');
  if (!/^[a-z0-9_-]{4,64}$/i.test(id)) return { ok: false, erro: 'id inválido' };
  const pautas = (await kv.get('cfg:pautas', 'json')) || [];

  if (alvo.tipo === 'pauta') {
    const p = pautas.find((x) => x.id === id);
    if (!p) return { ok: false, erro: 'pauta não encontrada' };
    if (p.status !== 'publicada') { p.status = 'publicada'; await kv.put('cfg:pautas', JSON.stringify(pautas)); }
    return { ok: true };
  }

  const it = await kv.get(`pool:${id}`, 'json');
  if (!it) return { ok: false, erro: 'publicação não encontrada no pool' };
  if (it.status !== 'publicado') {
    it.status = 'publicado';
    if (!it.dia) it.dia = hoje;
    it.publicadoEm = it.dia;
    await kv.put(`pool:${id}`, JSON.stringify(it));
  }
  // a pauta do encaixe acompanha o item (sincronizarPauta, no Calendário)
  if (it.dia && it.pos != null) {
    const p = pautas.find((x) => plataformaDaPauta(x) === it.rede && x.dia === it.dia && x.pos === it.pos);
    if (p && p.status !== 'publicada') { p.status = 'publicada'; await kv.put('cfg:pautas', JSON.stringify(pautas)); }
  }
  return { ok: true };
}

// KPIs do Universo (Cid, 19/11). Uma chamada só para um período (o hub pede 12 meses de uma vez):
//   dias:        { 'AAAA-MM-DD': { alcance, interacoes, visitas, toques, novos, seguidores } }, os mesmos números
//                de instagramDoDia; seguidores = total no fim do dia (retrato tirado na coleta da manhã seguinte)
//   publicacoes: { 'AAAA-MM': { instagram, feed, reels, pinterest } }. Instagram pelos posts coletados da conta
//                (ig:posts, dia de Brasília; stories não entram), Pinterest pelos pins confirmados no pool.
const DIA_RE = /^\d{4}-\d{2}-\d{2}$/;
export async function periodo(env, de, ate) {
  const kv = env.UNIVERSO;
  if (!DIA_RE.test(de || '') || !DIA_RE.test(ate || '') || de > ate) return { erro: 'envie de e ate como AAAA-MM-DD' };
  if (Date.parse(ate) - Date.parse(de) > 400 * 86400000) return { erro: 'período de no máximo 400 dias' };
  const [diasIg, posts, pool] = await Promise.all([kv.get('ig:dias', 'json'), kv.get('ig:posts', 'json'), listarPool(kv)]);
  const dias = {};
  for (let d = de; d <= ate; d = somarDiasG(d, 1)) {
    const x = diasIg?.[d];
    if (!x) continue;
    dias[d] = {
      alcance: x.alcance ?? null, interacoes: x.interacoes ?? null, visitas: x.visitas ?? null,
      toques: x.toques ?? null, novos: x.seguiram ?? x.novos ?? null,
      seguidores: diasIg?.[somarDiasG(d, 1)]?.seguidores ?? null,
    };
  }
  const publicacoes = {};
  const conta = (dia, campo) => {
    if (!dia || dia < de || dia > ate) return;
    const m = (publicacoes[dia.slice(0, 7)] ||= { instagram: 0, feed: 0, reels: 0, pinterest: 0 });
    m[campo]++;
    if (campo === 'feed' || campo === 'reels') m.instagram++;
  };
  for (const p of Object.values(posts || {})) {
    if (p.produto === 'STORY') continue;
    conta(p.dia, p.produto === 'REELS' ? 'reels' : 'feed');
  }
  for (const it of pool) if (it.rede === 'pinterest' && it.status === 'publicado') conta(it.publicadoEm || it.dia, 'pinterest');
  return { de, ate, dias, publicacoes };
}
