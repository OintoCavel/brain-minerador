// Variações de criativos: escolhe os criativos de intimidade dos concorrentes que estão escalando
// e depois publica no Brain o que o Claude gerou.
//   node variacoes.mjs selecionar   -> trabalho/entrada.json + trabalho/base.md + trabalho/img/*.jpg
//   node variacoes.mjs publicar     -> lê trabalho/saida.json e grava no depósito privado "variacoes"
import fs from 'node:fs';

const SB = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SB || !KEY) { console.error('Faltam SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY'); process.exit(1); }
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const DIR = 'trabalho', QTD = Number(process.env.QTD || 10), MIN_DIAS = 7;
const HOJE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const menosDias = n => new Date(Date.parse(HOJE + 'T12:00:00Z') - n * 864e5).toISOString().slice(0, 10);
const NOSSO = /sexo|sexual|orgasmo|prazer (feminino|masculino|a dois|na cama)|intimidade|t[aâ]ntric|massagem|libido|ere[cç][aã]o|ejacula|posi[cç][oõ]es|kama ?sutra|sedu[cç][aã]o|na cama|ponto g|er[oó]tic|pompoar|apimentar|preliminares|desejo sexual|squirt|enlouquecer (ele|ela)|fazer nele|deixar ele louco|na hora h|vida sexual/i;

async function rest(path) { const r = await fetch(`${SB}/rest/v1/${path}`, { headers: H }); if (!r.ok) throw new Error(`${r.status} ${await r.text()}`); return r.json(); }
async function ler(nome) { const r = await fetch(`${SB}/storage/v1/object/variacoes/${nome}?t=${Date.now()}`, { headers: { ...H, 'Cache-Control': 'no-cache' }, cache: 'no-store' }); if (!r.ok) return null; try { return await r.json(); } catch { return null; } }
async function gravar(nome, dados) {
  await fetch(`${SB}/storage/v1/bucket`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'variacoes', name: 'variacoes', public: false }) }).catch(() => {});
  const r = await fetch(`${SB}/storage/v1/object/variacoes/${nome}`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json', 'x-upsert': 'true', 'cache-control': 'max-age=0, no-cache' }, body: JSON.stringify(dados) });
  if (!r.ok) throw new Error(`gravar ${nome}: ${r.status} ${await r.text()}`);
}

async function selecionar() {
  fs.mkdirSync(`${DIR}/img`, { recursive: true });
  const antiga = (await ler('base.json')) || {}, base = {};
  for (const of of ['OF1', 'OF3', 'OF7', 'OF14']) { const x = await ler(`base-${of}.json`); if (x && x.texto) base[of] = x; else if (antiga[of]) base[of] = antiga[of]; }
  const ofertas = Object.entries(base).filter(([, v]) => v && String(v.texto || '').trim().length > 40);
  if (!ofertas.length) { console.log('Sem base de copy cadastrada no Brain: nada a fazer.'); fs.writeFileSync(`${DIR}/qtd.txt`, '0'); return; }
  const feitas = new Set(((await ler('feitas.json')) || []).map(String));
  // prioridade: concorrentes vigiados (aba Concorrentes e ofertas em Modelar) e criativo escalando agora (7 a 60 dias)
  // vigiados = mesma regra da aba Concorrentes: anúncio achado pela busca do concorrente e que é dele mesmo, ou da oferta com o domínio dele
  const norm = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const cs = await rest('concorrentes?select=nome,busca&ativo=eq.true').catch(() => []);
  const ofsVig = cs.length ? await rest(`ofertas?select=id,chave&chave=in.(${cs.map(c => `"${c.busca}"`).join(',')})`).catch(() => []) : [];
  const idsVig = new Set(ofsVig.map(o => o.id));
  const modelar = new Set((await rest('ofertas?select=id&status=eq.modelar').catch(() => [])).map(o => o.id));
  const ehVigiado = a => { if (idsVig.has(a.oferta_id) || modelar.has(a.oferta_id)) return true;
    const pk = String(a.palavra_chave || ''); if (!pk.startsWith('concorrente:')) return false;
    const c = cs.find(x => 'concorrente:' + x.busca === pk); if (!c) return false; const an = norm(a.anunciante), nm = norm(c.nome);
    return !!an && (an.includes(nm) || (nm.includes(an) && an.length >= 5) || (!c.busca.includes('.') && an.includes(norm(c.busca)))); };
  // "escalando" = muitos anúncios iguais e recente; criativo muito antigo vale menos
  const pontos = a => { const recencia = a.dias <= 45 ? 1 : a.dias <= 120 ? 0.6 : 0.3;
    return (a.vigiado ? 2 : 1) * recencia * (1 + Math.min(a.criativos_iguais || 0, 30)); };
  const ads = [];
  for (let off = 0; off < 20000; off += 1000) { // o banco devolve no máximo 1000 por vez: busca em páginas
    const pg = await rest(`anuncios?select=id,anunciante,inicio,criativos_iguais,formato,copy,imagem_url,oferta_id,palavra_chave&imagem_url=not.is.null&inicio=lte.${menosDias(MIN_DIAS)}&visto_em=gte.${menosDias(1)}&order=id.asc&offset=${off}&limit=1000`);
    ads.push(...pg); if (pg.length < 1000) break;
  }
  const cand = ads.map(a => ({ ...a, vigiado: ehVigiado(a) })).filter(a => !feitas.has(String(a.id)) && (a.vigiado || (NOSSO.test(a.copy || '') && !/Estamos com problemas para reproduzir/i.test(a.copy || ''))))
    .map(a => ({ ...a, dias: Math.round((Date.parse(HOJE) - Date.parse(a.inicio)) / 864e5) }))
    .map(a => ({ ...a, nota: pontos(a) })).sort((x, y) => (y.vigiado - x.vigiado) || y.nota - x.nota); // vigiados sempre na frente
  const porAnunciante = {}, escolhidos = [];
  for (const a of cand) { // no máximo 2 do mesmo anunciante, para variar
    const k = (a.anunciante || '').toLowerCase(); if ((porAnunciante[k] || 0) >= 2) continue;
    if (a.vigiado && escolhidos.filter(x => x.vigiado).length >= 3) continue;
    const img = await fetch(a.imagem_url).catch(() => null); if (!img || !img.ok) continue;
    fs.writeFileSync(`${DIR}/img/${a.id}.jpg`, Buffer.from(await img.arrayBuffer()));
    porAnunciante[k] = (porAnunciante[k] || 0) + 1; escolhidos.push(a);
    if (escolhidos.length >= QTD) break;
  }
  fs.writeFileSync(`${DIR}/entrada.json`, JSON.stringify(escolhidos.map(a => ({ ad_id: String(a.id), anunciante: a.anunciante, dias_rodando: a.dias, anuncios_iguais: a.criativos_iguais, formato: a.formato, copy: a.copy, imagem: `${DIR}/img/${a.id}.jpg` })), null, 2));
  fs.writeFileSync(`${DIR}/base.md`, ofertas.map(([of, v]) => `## ${of}\n\n${v.texto}`).join('\n\n'));
  fs.writeFileSync(`${DIR}/qtd.txt`, String(escolhidos.length));
  console.log(`Anúncios lidos: ${ads.length} · candidatos: ${cand.length} (${cand.filter(a => a.vigiado).length} de concorrentes vigiados)`);
  console.log(`Escolhidos ${escolhidos.length} criativos: ${escolhidos.map(a => `${a.anunciante} ${a.dias}d${a.vigiado ? ' (vigiado)' : ''}`).join(' | ')}. Ofertas com base: ${ofertas.map(o => o[0]).join(', ')}`);
}

async function publicar() {
  const entrada = JSON.parse(fs.readFileSync(`${DIR}/entrada.json`, 'utf8'));
  let saida; try { saida = JSON.parse(fs.readFileSync(`${DIR}/saida.json`, 'utf8')); } catch (e) { console.error('saida.json ausente ou inválido'); process.exit(1); }
  const porId = Object.fromEntries(entrada.map(a => [a.ad_id, a]));
  const vs = (saida.variacoes || []).filter(v => v && porId[String(v.ad_id)] && v.gancho && v.oferta).map(v => ({ ...v, formato: porId[String(v.ad_id)].formato === 'video' && v.formato === 'video' ? 'video' : 'imagem' })).map(v => ({
    ad_id: String(v.ad_id), oferta: String(v.oferta).slice(0, 6), formato: v.formato,
    por_que_escala: String(v.por_que_escala || '').slice(0, 600), gancho: String(v.gancho).slice(0, 200),
    texto_na_imagem: (Array.isArray(v.texto_na_imagem) ? v.texto_na_imagem : []).map(String).slice(0, 8),
    legenda: String(v.legenda || '').slice(0, 2500), prompt_imagem: v.formato === 'imagem' ? String(v.prompt_imagem || '').slice(0, 6000) : '',
    roteiro_video: v.formato === 'video' && v.roteiro_video ? String(v.roteiro_video).slice(0, 3000) : null, narracao: v.formato === 'video' && v.narracao ? String(v.narracao).slice(0, 800) : null, cuidado_facebook: String(v.cuidado_facebook || '').slice(0, 400),
  }));
  if (!vs.length) { console.log('Nenhuma variação válida.'); return; }
  const carimbo = new Date().toISOString().replace(/[:.]/g, '-');
  for (const v of vs) { // sobe o vídeo animado, se tiver
    const arq = `${DIR}/videos/${v.ad_id}.mp4`; if (v.formato !== 'video' || !fs.existsSync(arq)) continue;
    const caminho = `videos/${v.ad_id}-${carimbo}.mp4`;
    const r = await fetch(`${SB}/storage/v1/object/variacoes/${caminho}`, { method: 'POST', headers: { ...H, 'Content-Type': 'video/mp4', 'x-upsert': 'true' }, body: fs.readFileSync(arq) });
    if (r.ok) v.video = caminho; else console.log('não subiu o vídeo', v.ad_id, r.status);
  }
  const fmtReal = Object.fromEntries(vs.map(v => [v.ad_id, v.formato]));
  const lote = { criado: new Date().toISOString(), dia: HOJE,
    concorrentes: entrada.filter(a => vs.some(v => v.ad_id === a.ad_id)).map(a => ({ ad_id: a.ad_id, anunciante: a.anunciante, dias_rodando: a.dias_rodando, anuncios_iguais: a.anuncios_iguais, formato: fmtReal[a.ad_id] || (a.formato === 'video' ? 'video' : 'imagem'), copy: String(a.copy || '').slice(0, 600),
      imagem_url: `${SB}/storage/v1/object/public/criativos/${a.ad_id}.jpg` })), variacoes: vs };
  await gravar(`lotes/${carimbo}.json`, lote);
  // usados = os que ganharam variação + os que o Claude disse que não combinam; os que sobraram voltam na próxima rodada
  const usados = [...new Set([...vs.map(v => v.ad_id), ...(saida.pulados || []).map(String).filter(id => porId[id])])];
  const feitas = (await ler('feitas.json')) || [];
  await gravar('feitas.json', [...new Set([...usados, ...feitas.map(String)])].slice(0, 3000));
  console.log(`Publicadas ${vs.length} variações de ${entrada.length} criativos.`);
}

async function limpar() { // apaga as variações já feitas e a lista de usados, para refazer tudo
  const lista = await fetch(`${SB}/storage/v1/object/list/variacoes`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: 'lotes/', limit: 1000 }) }).then(r => r.json()).catch(() => []);
  const nomes = (lista || []).filter(o => o.name && /\.json$/.test(o.name)).map(o => 'lotes/' + o.name);
  if (nomes.length) await fetch(`${SB}/storage/v1/object/variacoes`, { method: 'DELETE', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [...nomes, 'feitas.json'] }) });
  else await fetch(`${SB}/storage/v1/object/variacoes`, { method: 'DELETE', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: ['feitas.json'] }) });
  console.log(`Apagados ${nomes.length} lotes e a lista de usados.`);
}

const modo = process.argv[2];
if (modo === 'selecionar') await selecionar();
else if (modo === 'publicar') await publicar();
else if (modo === 'limpar') await limpar();
else { console.error('use: selecionar | publicar'); process.exit(1); }
