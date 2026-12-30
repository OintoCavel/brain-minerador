// Brain · minerador da Biblioteca de Anúncios (Brasil, só ativos)
// 1) busca as palavras do Vitor e do Rafael + palavras descobertas sozinho (com nota)
// 2) vigia concorrentes  3) agrupa por oferta  4) conta anúncios ativos
// 5) preço, cópias e tipo de página das ofertas boas  6) descobre palavras novas nas ofertas boas
// 7) salva imagens, grava tudo e cria alertas. Nenhuma chave fica aqui: vêm dos Secrets do GitHub.
import { chromium } from 'playwright';
import { execFile } from 'node:child_process';

const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SB || !KEY) { console.error('Faltam os secrets SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no GitHub.'); process.exit(1); }

const MAX_BUSCAS_DOMINIO = Number(process.env.MAX_BUSCAS_DOMINIO || 50);
const MAX_IMAGENS = Number(process.env.MAX_IMAGENS || 80);
let subidas = 0, subidasConc = 0; // imagens enviadas nesta rodada
const HOJE = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); // dia em Brasília
const MAX_MIN = Number(process.env.MAX_MINUTOS || 32);   // tempo máximo de busca por rodada
const MAX_AUTO = Number(process.env.MAX_AUTO || 60);      // palavras descobertas buscadas por rodada
const NOVAS_POR_RODADA = Number(process.env.NOVAS_POR_RODADA || 12);
const T0 = Date.now(); const minutos = () => (Date.now() - T0) / 60000;
const diasAtras = n => new Date(Date.now() - 3 * 3600e3 - n * 864e5).toISOString().slice(0, 10);
// pontos de partida da descoberta: sinais de oferta low ticket, de qualquer nicho
const SEMENTES = ['acesso vitalício', 'apostila completa', 'curso completo', 'moldes prontos', 'projetos prontos', 'receba no whatsapp',
  'aprenda do zero', 'passo a passo completo', 'pdf completo', 'planilha pronta', 'kit completo', 'ebook completo', 'videoaulas',
  'renda extra em casa', 'guia completo', 'certificado incluso', 'mais de 100 modelos', 'pacote completo'];

async function sb(path, { method = 'GET', body, prefer = '' } = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    method, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: prefer },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`Supabase ${method} ${path.slice(0, 80)}: ${r.status} ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}
const emLotes = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const lista = vals => encodeURIComponent(vals.map(v => `"${String(v).replace(/"/g, '')}"`).join(','));

const MES = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
const iso = s => { const m = (s || '').match(/(\d{1,2}) de (\w{3}) de (\d{4})/); return m ? `${m[3]}-${String(MES[m[2]]).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null; };
const slug = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Lê um cartão de anúncio a partir do texto dele
function lerCartao(texto, img, url) {
  const i = texto.indexOf('Identificação da biblioteca: ');
  if (i < 0) return null;
  const ant = texto.slice(0, i), p = texto.slice(i + 29);
  const id = (p.match(/^(\d+)/) || [])[1];
  if (!id) return null;
  const ativo = !/Inativo/.test(ant.split('\n').slice(-3).join(' '));
  const inicio = iso((p.match(/Veiculação iniciada em ([^\n]+)/) || p.match(/\n(\d{1,2} de \w{3} de \d{4}) a /) || [])[1]);
  const criativos = Number((p.match(/(\d+) anúncios usam esse criativo/) || [])[1] || 1);
  const corpo = p.split(/Ver resumo|Ver detalhes do anúncio/)[1] || '';
  const video = /\d:\d\d \/ \d/.test(corpo);
  const linhas = corpo.split('\n').map(s => s.trim()).filter(Boolean);
  const pi = linhas.indexOf('Patrocinado');
  const anunciante = pi > 0 ? linhas[pi - 1] : linhas[0];
  const fim = linhas.findIndex((l, k) => k > pi && (l === 'Copy link' || l.startsWith('Shows:')));
  const resto = linhas.slice(pi + 1, fim > pi ? fim : undefined).filter(l => !/^\d+:\d+ \//.test(l) && !/^(Open in new tab|Download Media|The video will be downloaded)/.test(l));
  const link = [...resto].reverse().find(l => /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(l)) || '';
  return { id, ativo, inicio, criativos, video, anunciante, copy: resto.join(' ').slice(0, 1500), link, url: url || null, img: img || null };
}

// Lê os cartões da página, cada um com a sua imagem principal (com plano B só por texto)
async function lerPagina(page) {
  const cartoes = await page.evaluate(() => {
    const marca = 'Identificação da biblioteca:';
    const alvos = [...document.querySelectorAll('span,div')].filter(e => e.childElementCount === 0 && (e.textContent || '').includes(marca));
    const vistos = new Set(), out = [];
    for (const a of alvos) {
      let raiz = a;
      while (raiz.parentElement && (raiz.parentElement.innerText || '').split(marca).length === 2) raiz = raiz.parentElement;
      if (vistos.has(raiz)) continue; vistos.add(raiz);
      const idm = (raiz.innerText || '').match(/Identificação da biblioteca: (\d+)/); if (idm) raiz.setAttribute('data-brain-ad', idm[1]);
      let img = null, melhor = 0;
      for (const im of raiz.querySelectorAll('img')) { const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height; if (w >= 150 && w * h > melhor) { melhor = w * h; img = im.currentSrc || im.src; } }
      if (!img) { const v = raiz.querySelector('video[poster]'); if (v) img = v.poster; }
      if (!img) for (const el of raiz.querySelectorAll('[style*="background-image"]')) { const m = (el.getAttribute('style') || '').match(/url\(["']?(https[^"')]+)/); if (m && el.offsetWidth >= 150) { img = m[1]; break; } }
      // imagem que ainda não carregou (fica fora da tela): pega pelo endereço, pulando a foto de perfil
      if (!img) { const cands = [...raiz.querySelectorAll('img')].map(im => im.currentSrc || im.src || im.getAttribute('src') || '').filter(u => /fbcdn|scontent/.test(u) && !/[sp]\d{2,3}x\d{2,3}|_s\d{2}x/.test(u)); if (cands.length) img = cands[cands.length > 1 ? 1 : 0]; }
      // id da página do anunciante (para contar TODOS os anúncios dela, não só os que a busca achou)
      let pid = null;
      for (const an of raiz.querySelectorAll('a[href]')) { const m = (an.href || '').match(/facebook\.com\/(?:profile\.php\?id=)?(\d{8,})(?:[/?]|$)|view_all_page_id=(\d{8,})/); if (m) { pid = m[1] || m[2]; break; } }
      // endereço real do anúncio (o cartão só mostra o domínio)
      let url = null;
      for (const an of raiz.querySelectorAll('a[href]')) {
        let h = an.href || '';
        try { const u = new URL(h); if (/(^|\.)facebook\.com$/.test(u.hostname) && u.pathname === '/l.php') h = u.searchParams.get('u') || ''; } catch (e) { continue; }
        if (/^https?:\/\//.test(h) && !/(facebook|instagram|fb)\.(com|me)|fbcdn|whatsapp|wa\.me/.test(h)) { url = h.split('#')[0].slice(0, 500); break; }
      }
      const vd = raiz.querySelector('video'); const vsrc = vd ? (vd.currentSrc || vd.src || vd.querySelector('source')?.src || null) : null;
      out.push({ texto: raiz.innerText, img, url, pid, vsrc: vsrc && /^https:/.test(vsrc) ? vsrc : null });
    }
    return out;
  });
  let lidos = cartoes.map(c => { const a = lerCartao(c.texto, c.img, c.url); return a ? { ...a, pid: c.pid || null, vsrc: c.vsrc || null } : null; }).filter(Boolean);
  if (!lidos.length) { // plano B: texto da página inteira
    const t = await page.evaluate(() => document.body.innerText);
    const partes = t.split('Identificação da biblioteca: ');
    lidos = partes.slice(1).map((p, i) => lerCartao(partes[i].split('\n').slice(-3).join('\n') + '\nIdentificação da biblioteca: ' + p, null)).filter(Boolean);
  }
  return lidos;
}

const PLATAFORMAS = ['inlead.digital', 'vkdigital.com.br'];
// lojas, apps e marcas grandes nunca são oferta low ticket
const BLOQUEIO = /(^|\.)(apple\.com|itunes|play\.google|google\.com|youtube\.com|ifood|mercadolivre|mercadolibre|amazon|shopee|magazineluiza|magalu|americanas|casasbahia|aliexpress|shein|temu|tiktok|linkedin|uber|99app|nubank|picpay|itau|bradesco|santander|caixa\.gov|bb\.com\.br|bancointer|c6bank|mercadopago|netflix|spotify|globo\.com|olx|booking|airbnb|decolar|hapvida|unimed|vivo\.com|claro\.com|tim\.com|oi\.com|natura|boticario|avon|renner|riachuelo|cea\.com|netshoes|centauro|kabum|carrefour|assai|atacadao|samsung|motorola|xiaomi|microsoft|meta\.com|whatsapp\.com|gov\.br|edu\.br|jus\.br|adobe|canva|figma|notion|dropbox|zoom\.us|hubspot|salesforce|shopify|wix|godaddy|hostinger|reelshort|dramabox|shortmax|goodshort|flextv|netshort|iwnchbwgroup|loft\.com|quintoandar|zapimoveis|vivareal|serasa|creditas|porto|sulamerica|localiza|movida|rappi|stone\.com|pagseguro|cielo|hotmart\.com|kiwify\.com|eduzz)(\.|$|\/)/i;
function chaveOferta(a) {
  const l = (a.link || a.url || '').toLowerCase();
  if (/whatsapp|wa\.me/.test(l)) return a.anunciante ? `whatsapp:${slug(a.anunciante)}` : null;
  if (!l) return null;
  if (/instagram\.com|facebook\.com|fb\.me|play\.google|apps\.apple/.test(l)) return null;
  if (BLOQUEIO.test(l.replace(/^https?:\/\//, ''))) return null;
  let host = l.replace(/^https?:\/\//, '').split('/')[0];
  host = host.replace(/^(www|oferta|ofertas|web|sf|lp|go|pay|checkout|pagina|site)\./, '');
  // plataformas usadas por muitos anunciantes diferentes: a oferta é o caminho, não o domínio
  if (PLATAFORMAS.some(d => host === d || host.endsWith('.' + d)) && a.url) {
    const seg = (a.url.replace(/^https?:\/\/[^/]+/, '').split(/[/?#]/).filter(Boolean)[0] || '').toLowerCase().slice(0, 60);
    if (seg) return `${host}/${seg}`;
  }
  return host || null;
}

async function abrir(page, q) {
  const url = `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=BR&q=${encodeURIComponent(q)}&search_type=keyword_unordered&media_type=all`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(4000);
}
async function rolar(page, vezes) { for (let i = 0; i < vezes; i++) { await page.mouse.wheel(0, 20000); await page.waitForTimeout(1800); } }
const contarResultados = t => { const n = (t.match(/~?([\d.]+) resultados?/) || [])[1]; return n ? Number(n.replace(/\./g, '')) : null; };

// ---------- dados do banco ----------
let todasPalavras = await sb('palavras_chave?select=id,termo,nicho,ativo,origem,nota,buscas,achou');
if (!todasPalavras.some(p => p.origem === 'auto')) { // primeira vez: planta as sementes
  await sb('palavras_chave?on_conflict=termo', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal',
    body: SEMENTES.map(t => ({ termo: t, nicho: 'novo', ativo: true, origem: 'auto', veio_de: 'semente' })) });
  todasPalavras = await sb('palavras_chave?select=id,termo,nicho,ativo,origem,nota,buscas,achou');
}
const manuais = todasPalavras.filter(p => p.ativo && p.origem !== 'auto');
const autos = todasPalavras.filter(p => p.ativo && p.origem === 'auto').sort((a, b) => b.nota - a.nota || a.buscas - b.buscas).slice(0, MAX_AUTO);
const kws = [...manuais, ...autos];
const jaExiste = new Set(todasPalavras.map(p => slug(p.termo)));
const ignorados = (await sb('dominios_ignorados?select=chave')).map(r => r.chave);
const ignorar = ch => ignorados.some(d => ch === d || ch.endsWith('.' + d));
const concorrentes = await sb('concorrentes?ativo=eq.true&select=id,nome,busca');
const modelar = await sb('ofertas?status=eq.modelar&select=id,chave');
console.log(`Palavras: ${manuais.length} suas + ${autos.length} descobertas · concorrentes: ${concorrentes.length} · ofertas em Modelar: ${modelar.length}`);

// Google Chrome de verdade (já vem na máquina do GitHub): toca vídeo H.264, então a prévia dos vídeos aparece.
// Se não tiver, usa o Chromium do Playwright.
const browser = await chromium.launch({ channel: 'chrome' }).catch(e => { console.log(`Chrome indisponível (${e.message.split('\n')[0]}), usando Chromium`); return chromium.launch(); });
const ctx = await browser.newContext({ locale: 'pt-BR', viewport: { width: 1366, height: 900 },
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
const page = await ctx.newPage();

const anuncios = new Map(); // id -> anúncio
const porConcorrente = new Map(); // concorrente id -> [ids]
async function buscar(termo, origem, nicho, vezes = 6) {
  await abrir(page, termo);
  // a Biblioteca tira da tela os cartões que já passaram: lê a cada rolada e junta tudo
  const junto = new Map();
  for (let i = 0; i <= vezes; i++) {
    for (const a of await lerPagina(page)) if (!junto.has(a.id)) junto.set(a.id, a);
    if (i < vezes) { await page.mouse.wheel(0, 20000); await page.waitForTimeout(1800); }
  }
  const lidos = [...junto.values()];
  for (const a of lidos) {
    if (!a.ativo) continue;
    const ja = anuncios.get(a.id);
    if (!ja) anuncios.set(a.id, { ...a, palavra_chave: origem, nicho });
    else if (!ja.img && a.img) ja.img = a.img;
  }
  return lidos;
}
const buscados = []; let vazios = 0;
for (const k of kws) {
  if (minutos() > MAX_MIN) { console.log(`Tempo da rodada esgotado (${MAX_MIN} min): o resto fica para a próxima.`); break; }
  try {
    const l = await buscar(k.termo, k.termo, k.origem === 'auto' ? 'novo' : k.nicho, k.origem === 'auto' ? 8 : 10);
    buscados.push(k);
    console.log(`"${k.termo}"${k.origem === 'auto' ? ' (descoberta)' : ''}: ${l.length} anúncios`);
    vazios = l.length ? 0 : vazios + 1;
    if (vazios >= 4) { console.log('4 buscas seguidas sem nada: a Biblioteca pode estar bloqueando. Parando as buscas desta rodada.'); break; }
  } catch (e) { console.log(`"${k.termo}": erro ${e.message}`); }
}
for (const c of concorrentes) {
  try { const l0 = await buscar(c.busca, `concorrente:${c.busca}`, 'intimidade', 6);
    // a busca traz também anúncios de outros que só citam o nome: fica só o que é do concorrente
    const nz = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const l = l0.filter(a => (c.busca.includes('.') && chaveOferta(a) === c.busca) || nz(a.anunciante).includes(nz(c.nome)) || nz(c.nome).includes(nz(a.anunciante)) && nz(a.anunciante).length >= 5 || (!c.busca.includes('.') && nz(a.anunciante).includes(nz(c.busca))));
    for (const a of l0) if (!l.includes(a) && anuncios.get(a.id)?.palavra_chave === `concorrente:${c.busca}`) anuncios.get(a.id).palavra_chave = `cita:${c.busca}`;
    porConcorrente.set(c.id, l.filter(a => a.ativo).map(a => a.id)); console.log(`concorrente "${c.nome}": ${l.length} anúncios`);
    // vídeos deles sem imagem ainda: print do vídeo ~2 s depois do começo (a prévia do Facebook costuma ser tela preta)
    const vids = l.filter(a => a.ativo && a.video).map(a => a.id);
    if (vids.length) { const tem = new Set((await sb(`anuncios?select=id&imagem_url=not.is.null&id=in.(${vids.join(',')})`).catch(() => [])).map(r => r.id));
      for (const id of vids) if (!tem.has(id)) await printCapa(page, anuncios.get(id), true); } }
  catch (e) { console.log(`concorrente "${c.nome}": erro ${e.message}`); }
}

// ---------- agrupa por oferta ----------
const ofertas = new Map();
for (const a of anuncios.values()) {
  const ch = chaveOferta(a); if (!ch || ignorar(ch)) continue;
  const o = ofertas.get(ch) || { chave: ch, nicho: a.nicho, destino: a.link || null, tipo_funil: ch.startsWith('whatsapp:') ? 'x1' : 'pagina', anunciantes: new Set(), inicio: a.inicio, vistos: 0, criativos: 0, ads: [] };
  o.anunciantes.add(a.anunciante); o.vistos++; o.criativos += a.criativos; o.ads.push(a);
  if (a.pid) { o.pids = o.pids || {}; o.pids[a.pid] = (o.pids[a.pid] || 0) + 1; }
  if (a.nicho && a.nicho !== 'novo') o.nicho = a.nicho; // palavra sua manda mais que palavra descoberta
  if (a.inicio && (!o.inicio || a.inicio < o.inicio)) o.inicio = a.inicio;
  ofertas.set(ch, o);
}

// ---------- conta anúncios ativos: as mais fortes + todas em Modelar + as dos concorrentes ----------
const forcar = new Set([...modelar.map(m => m.chave), ...concorrentes.map(c => c.busca)].filter(ch => ch.includes('.') && !ch.startsWith('whatsapp:')));
const fortes = [...ofertas.values()].filter(o => !o.chave.startsWith('whatsapp:')).sort((a, b) => b.criativos - a.criativos).slice(0, MAX_BUSCAS_DOMINIO).map(o => o.chave);
const naLista = (await sb('ofertas?select=chave&anuncios_ativos=gte.5&status=neq.descartada&minha_oferta=eq.false&chave=not.like.whatsapp:*&order=anuncios_ativos.desc&limit=60').catch(() => [])).map(r => r.chave).filter(ch => ch.includes('.'));
const contar = [...new Set([...forcar, ...fortes, ...naLista])];
const precisaCapa = new Set(); // ofertas sem imagem: tira print do criativo enquanto a busca está aberta
for (const ch of contar) {
  if (minutos() > MAX_MIN + 16) { console.log('Contagens: tempo esgotado'); break; }
  try {
    await abrir(page, ch); await rolar(page, 2);
    const t = await page.evaluate(() => document.body.innerText);
    const total = contarResultados(t);
    const lidos = (await lerPagina(page)).filter(a => a.ativo);
    let o = ofertas.get(ch);
    if (!o) { // oferta vigiada que não apareceu hoje nas palavras-chave
      if (!lidos.length && !total) continue;
      o = { chave: ch, nicho: null, destino: null, tipo_funil: 'pagina', anunciantes: new Set(), inicio: null, vistos: 0, criativos: 0, ads: [] };
      ofertas.set(ch, o);
    }
    for (const a of lidos) {
      if (!anuncios.has(a.id)) { anuncios.set(a.id, { ...a, palavra_chave: `radar:${ch}`, nicho: null }); o.ads.push(anuncios.get(a.id)); o.anunciantes.add(a.anunciante); o.vistos++; o.criativos += a.criativos; }
      else { if (a.img) anuncios.get(a.id).img = a.img; if (a.vsrc) anuncios.get(a.id).vsrc = a.vsrc; } // endereço mais novo (o do Facebook expira)
      if (a.inicio && (!o.inicio || a.inicio < o.inicio)) o.inicio = a.inicio;
    }
    if (total) o.total = total;
    if (!o.ads.some(a => a.imagem_url) && lidos.length) { const naTela = o.ads.filter(a => lidos.some(l => l.id === a.id)); const alvo = naTela.sort((x, y) => y.criativos - x.criativos)[0]; if (alvo) { await printCapa(page, alvo); if (alvo.imagem_url) precisaCapa.add(ch); } }
  } catch (e) { console.log(`Contagem ${ch}: erro ${e.message}`); }
}

// X1 (WhatsApp): a busca por palavra só acha parte dos anúncios. Conta todos buscando pelo nome do anunciante
// (sem login a página do anunciante não mostra nada) e só aceita o total se quase todos os anúncios achados forem dele.
// Entram as X1 de hoje e as X1 que já estão na lista do Brain, mesmo que não tenham aparecido hoje.
const pidDe = o => o.pids ? Object.entries(o.pids).sort((a, b) => b[1] - a[1])[0][0] : null;
const x1Banco = await sb('ofertas?select=chave,anunciantes,nicho,pagina_id&chave=like.whatsapp:*&anuncios_ativos=gte.5&status=neq.descartada&minha_oferta=eq.false&order=anuncios_ativos.desc&limit=25');
for (const r of x1Banco) if (!ofertas.has(r.chave) && (r.anunciantes || [])[0])
  ofertas.set(r.chave, { chave: r.chave, nicho: r.nicho, destino: null, tipo_funil: 'x1', anunciantes: new Set(r.anunciantes.slice(0, 1)), inicio: null, vistos: 0, criativos: 0, ads: [], pagina_id: r.pagina_id || null, soBanco: true });
const x1 = [...ofertas.values()].filter(o => o.chave.startsWith('whatsapp:') && [...o.anunciantes][0] && (o.soBanco || o.vistos >= 2))
  .sort((a, b) => (b.soBanco - a.soBanco) || b.vistos - a.vistos).slice(0, 40);
let contadosX1 = 0;
for (const o of x1) {
  if (minutos() > MAX_MIN + 10) break;
  try {
    const nome = [...o.anunciantes][0];
    await abrir(page, nome); await rolar(page, 3);
    const total = contarResultados(await page.evaluate(() => document.body.innerText));
    const l2 = (await lerPagina(page)).filter(a => a.ativo);
    const dele = l2.filter(a => slug(a.anunciante) === slug(nome));
    // só os anúncios que levam ao WhatsApp são desta oferta; os que levam a site vão para a oferta do site
    const zap = dele.filter(a => (chaveOferta(a) || '').startsWith('whatsapp:'));
    for (const a of dele) {
      if (anuncios.has(a.id)) continue;
      const ch = chaveOferta(a); if (!ch || ignorar(ch)) continue;
      const alvo = ch.startsWith('whatsapp:') ? o : ofertas.get(ch);
      anuncios.set(a.id, { ...a, palavra_chave: `pagina:${o.chave}`, nicho: o.nicho });
      if (!alvo) continue; // site que o robô não conhece: o anúncio fica guardado, a oferta do site aparece quando for buscada
      if (a.pid && alvo === o) { o.pids = o.pids || {}; o.pids[a.pid] = (o.pids[a.pid] || 0) + 1; }
      alvo.ads.push(anuncios.get(a.id)); alvo.anunciantes.add(a.anunciante); alvo.vistos++; alvo.criativos += a.criativos;
      if (a.inicio && (!alvo.inicio || a.inicio < alvo.inicio)) alvo.inicio = a.inicio;
    }
    // total de X1 = total do anunciante × parte que vai para o WhatsApp (só se quase tudo o que a busca achou for dele)
    const jaTem = o.ads.length; // anúncios de WhatsApp desta oferta (busca por palavra + busca pelo nome)
    if (total && l2.length >= 5 && dele.length / l2.length >= 0.8) { o.total = Math.max(jaTem, Math.round(total * zap.length / dele.length)); contadosX1++; }
    else o.total = jaTem;
    if (dele.length >= 3) o.checado = true;
    o.pagina_id = pidDe(o) || o.pagina_id || null;
  } catch (e) { console.log(`Contagem X1 ${o.chave}: erro ${e.message}`); }
}
// X1 do Brain que hoje não tem nenhum anúncio de WhatsApp (o anunciante só manda para site): zera, para sair da lista
for (const [ch, o] of ofertas) if (o.soBanco && !o.ads.length) {
  if (o.checado) await sb(`ofertas?chave=eq.${encodeURIComponent(ch)}`, { method: 'PATCH', prefer: 'return=minimal', body: { anuncios_ativos: 0, atualizado_em: new Date().toISOString() } }).catch(e => console.log(`zerar ${ch}: ${e.message}`));
  ofertas.delete(ch); // não achou nada hoje: deixa como estava
}
console.log(`X1 contadas pelo nome do anunciante: ${contadosX1}/${x1.length} · capas por print: ${precisaCapa.size}`);

const todas = [...ofertas.values()];
if (!todas.length) { await browser.close(); console.log('Nenhuma oferta lida hoje. Nada gravado.'); process.exit(anuncios.size ? 0 : 2); }

// ---------- estado anterior (para os alertas) ----------
const antes = new Map();
for (const g of emLotes(todas.map(o => o.chave), 80)) for (const r of await sb(`ofertas?select=id,chave,anuncios_ativos,status,nicho,destino,imagem_url,preco,tipo_pagina,descoberta_por,primeira_vez_vista,pagina_id&chave=in.(${lista(g)})`)) antes.set(r.chave, r);
const jaVistos = new Set();
for (const g of emLotes([...anuncios.keys()], 150)) for (const r of await sb(`anuncios?select=id,imagem_url&id=in.(${lista(g)})`)) { jaVistos.add(r.id); if (r.imagem_url) anuncios.get(r.id).imagem_url = r.imagem_url; }
const concorrenteTemHistorico = new Map();
for (const c of concorrentes) { const r = await sb(`anuncios?select=id&palavra_chave=eq.${encodeURIComponent('concorrente:' + c.busca)}&visto_em=lt.${HOJE}&limit=1`); concorrenteTemHistorico.set(c.id, r.length > 0); }

// print do criativo direto da tela (vídeo sem prévia): tira foto da maior mídia do cartão
// quadro do vídeo pelo ffmpeg (vem instalado na máquina do GitHub): pega 2 s depois do começo, ou 5 s se ainda estiver escuro
function quadro(src, seg) { return new Promise(res => execFile('ffmpeg', ['-loglevel', 'error', '-ss', String(seg), '-i', src, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', '-f', 'image2', 'pipe:1'],
  { encoding: 'buffer', timeout: 25000, maxBuffer: 5e6 }, (e, out) => res(e ? null : out))); }
async function subirCapa(a, buf, conc) {
  const up = await fetch(`${SB}/storage/v1/object/criativos/${a.id}.jpg`, { method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'image/jpeg', 'x-upsert': 'true' }, body: buf });
  if (up.ok) { a.imagem_url = `${SB}/storage/v1/object/public/criativos/${a.id}.jpg`; if (conc) subidasConc++; else subidas++; }
  return up.ok;
}
async function printCapa(page, a, conc = false) {
  if (!a || a.imagem_url || (conc ? subidasConc >= 60 : subidas >= MAX_IMAGENS)) return;
  if (a.vsrc) { for (const seg of [2, 5]) { const b = await quadro(a.vsrc, seg); if (b && b.length >= 9000) { if (await subirCapa(a, b, conc)) return; break; } } }
  try {
    const card = page.locator(`[data-brain-ad="${a.id}"]`).first();
    if (!(await card.count())) { console.log(`capa ${a.id}: cartão não achado`); return; }
    const midia = card.locator('video, img');
    let alvo = null, area = 0;
    for (let i = 0; i < Math.min(await midia.count(), 6); i++) { const b = await midia.nth(i).boundingBox().catch(() => null); if (b && b.width >= 150 && b.width * b.height > area) { area = b.width * b.height; alvo = midia.nth(i); } }
    if (!alvo) { // vídeo sem login vem como um bloco sem <video>: tira print do maior bloco do meio do cartão
      const ok = await card.evaluate(c => {
        const cb = c.getBoundingClientRect(), areaC = cb.width * cb.height; let melhor = null, m = 0;
        for (const el of c.querySelectorAll('div')) { const b = el.getBoundingClientRect(); const ar = b.width * b.height;
          if (b.width >= 200 && b.height >= 150 && b.height <= b.width * 2 && ar < areaC * 0.75 && ar > m && !(el.innerText || '').includes('Identificação da biblioteca')) { m = ar; melhor = el; } }
        if (melhor) melhor.setAttribute('data-brain-midia', '1'); return !!melhor; }).catch(() => false);
      if (ok) alvo = card.locator('[data-brain-midia="1"]').first();
    }
    if (!alvo) { console.log(`capa ${a.id}: sem mídia visível`); return; }
    if (/problemas para reproduzir/i.test(await alvo.innerText().catch(() => ''))) { console.log(`capa ${a.id}: vídeo não carregou`); return; }
    // vídeo: pula o começo (muitos começam com tela preta) e tira o print de ~2 s depois
    if ((await alvo.evaluate(el => el.tagName).catch(() => '')) === 'VIDEO') await alvo.evaluate(v => new Promise(res => {
      v.muted = true; const ir = () => { try { v.currentTime = Math.min(2, (v.duration || 4) / 2); } catch (e) { res(false); } };
      v.addEventListener('seeked', () => res(true), { once: true }); setTimeout(() => res(false), 7000);
      if (v.readyState >= 1) ir(); else { v.preload = 'auto'; v.addEventListener('loadedmetadata', ir, { once: true }); v.load(); }
    })).catch(() => {});
    await page.waitForTimeout(1500); // dá tempo de o vídeo mostrar o primeiro quadro
    await alvo.scrollIntoViewIfNeeded().catch(() => {}); await page.waitForTimeout(1200);
    const buf = await alvo.screenshot({ type: 'jpeg', quality: 72, timeout: 8000 });
    if (!buf || buf.length < 6000) { console.log(`capa ${a.id}: print vazio`); return; } // quadro preto/vazio
    const up = await fetch(`${SB}/storage/v1/object/criativos/${a.id}.jpg`, { method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'image/jpeg', 'x-upsert': 'true' }, body: buf });
    if (up.ok) { a.imagem_url = `${SB}/storage/v1/object/public/criativos/${a.id}.jpg`; if (conc) subidasConc++; else subidas++; }
  } catch (e) { /* capa é opcional */ }
}
// ---------- imagem do criativo principal de cada oferta ----------
async function salvarImagem(a, conc = false) {
  if (!a || a.imagem_url || !a.img || (conc ? subidasConc >= 60 : subidas >= MAX_IMAGENS)) return;
  try {
    const r = await ctx.request.get(a.img, { timeout: 20000 });
    if (!r.ok()) { console.log(`imagem ${a.id}: download ${r.status()}`); return; }
    const tipo = r.headers()['content-type'] || 'image/jpeg';
    const up = await fetch(`${SB}/storage/v1/object/criativos/${a.id}.jpg`, { method: 'POST',
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': tipo, 'x-upsert': 'true' }, body: await r.body() });
    if (up.ok) { a.imagem_url = `${SB}/storage/v1/object/public/criativos/${a.id}.jpg`; if (conc) subidasConc++; else subidas++; }
    else console.log(`imagem ${a.id}: storage ${up.status}`);
  } catch (e) { /* imagem é opcional */ }
}
// ---------- ofertas boas: preço, cópias, tipo de página ----------
const nAtivos = o => o.total ?? Math.max(o.vistos, o.criativos);
const LOW = /acesso vital|curso|apostila|e-?book|ebook|videoaula|v[ií]deo ?aulas?|aulas|\bpdf\b|moldes?|m[eé]todo|passo a passo|treinamento|mentoria|planilha|certificado|projetos prontos|receitas|guia (completo|digital|pr[aá]tico)|m[oó]dulos|material digital|quiz|concurso|aprova[cç][aã]o|estud(e|ar)/i;
const FISICO = /frete|entrega em|enviamos|envio imediato|loja|estoque|unidades|tamanhos?|cores dispon|[oó]culos|cosm[eé]tic|creme|s[eé]rum|shampoo|perfume|roupa|cal[cç]ado|t[eê]nis|suplemento|c[aá]psulas|corretor(es)? de im[oó]veis|vagas? de emprego|entre no grupo|grupo vip de (promo|ofertas)|procura-se corretor|notebook|laptop|smartphone/i;
const ehLow = o => { const t = o.ads.map(a => a.copy || '').join(' '); return LOW.test(t) && !(FISICO.test(t) && !/curso|apostila|e-?book|videoaula|aulas|pdf|mentoria/i.test(t)) && (!o.preco || precoNum(o.preco) <= 297); };
const precoNum = p => Number(String(p).replace(/[^\d,]/g, '').replace(',', '.'));
// idade da oferta: o anúncio mais antigo OU o dia em que o robô viu a oferta pela 1ª vez (quem sobe anúncio novo toda hora não perde a idade)
const desde = o => [o.inicio, antes.get(o.chave)?.primeira_vez_vista].filter(Boolean).sort()[0] || null;
// insistindo: oferta com 5+ dias que subiu 2+ anúncios novos nos últimos 3 dias (ninguém insiste em oferta que não dá dinheiro)
const novosRecentes = o => o.ads.filter(a => a.inicio && a.inicio >= diasAtras(3)).length;
const boa = o => nAtivos(o) >= 5 && desde(o) && desde(o) <= diasAtras(7);
const precoDe = t => { const v = [...String(t || '').matchAll(/R\$\s?(\d{1,4}(?:[.,]\d{2})?)/g)].map(m => Number(m[1].replace(',', '.'))).filter(n => n >= 5 && n <= 997); return v.length ? Math.min(...v) : null; };
const fmtPreco = n => n == null ? null : 'R$ ' + n.toFixed(2).replace('.', ',');
for (const o of todas) {
  o.copias = o.criativos;
  o.preco = fmtPreco(precoDe(o.ads.map(a => a.copy).join(' ')));
  o.descoberta_por = (o.ads.find(a => a.palavra_chave && !String(a.palavra_chave).includes(':')) || {}).palavra_chave || null;
}
const NOSSO = /sexo|sexual|orgasmo|prazer (feminino|masculino|a dois|na cama)|intimidade|t[aâ]ntric|libido|ere[cç][aã]o|ejacula|posi[cç][oõ]es|kama ?sutra|sedu[cç][aã]o|na cama|ponto g|masturba|er[oó]tic|pompoar|apimentar|preliminares|desejo sexual|vida sexual|sexualidade/i;
for (const o of todas) if (o.nicho === 'novo' && NOSSO.test(o.ads.map(a => a.copy || '').join(' '))) { o.nicho = 'intimidade'; for (const a of o.ads) a.nicho = 'intimidade'; }
const soDescoberta = o => o.ads.every(a => a.nicho === 'novo');
let descartadas = 0;
for (const o of [...todas]) if ((soDescoberta(o) && (nAtivos(o) < 3 || !ehLow(o))) || (nAtivos(o) >= 300 && !ehLow(o) && !NOSSO.test(o.ads.map(a => a.copy || '').join(' '))) || (nAtivos(o) >= 1000 && !NOSSO.test(o.ads.map(a => a.copy || '').join(' '))) || /novelinha|epis[oó]dios?\b|minis?s[eé]rie|drama(s)? (curtos?|chin)|s[eé]rie completa|cap[ií]tulo \d/i.test(o.ads.map(a => a.copy || '').join(' '))) { todas.splice(todas.indexOf(o), 1); ofertas.delete(o.chave); descartadas++; }
let paginas = 0;
const antesPag = new Map();
for (const g of emLotes(todas.map(o => o.chave), 80)) for (const r of await sb(`ofertas?select=chave,tipo_pagina&chave=in.(${lista(g)})`)) antesPag.set(r.chave, r.tipo_pagina);
for (const o of todas.filter(o => boa(o) || soDescoberta(o) || !antesPag.get(o.chave)).sort((a, b) => nAtivos(b) - nAtivos(a)).slice(0, 80)) {
  const url = (o.ads.find(a => a.url) || {}).url; if (!url || minutos() > MAX_MIN + 8) continue;
  try {
    let erro = null; const r = await ctx.request.get(url, { timeout: 20000 }).catch(e => { erro = String(e.message || e); return null; });
    // só conta como fora do ar se o endereço não existe ou a página foi apagada; bloqueio de robô (403/429/503) não é fora do ar
    const morto = (!r && /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ERR_NAME|getaddrinfo|certificate/i.test(erro || '')) || (r && [404, 410].includes(r.status()));
    if (morto) { o.tipo_pagina = antesPag.get(o.chave) === 'Fora do ar?' || antesPag.get(o.chave) === 'Fora do ar' ? 'Fora do ar' : 'Fora do ar?'; continue; }
    if (!r || !r.ok()) continue;
    const html = (await r.text()).slice(0, 2_000_000), texto = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const hostDe = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
    // compara o domínio principal (perp.catiadamasceno.com.br e catiadamasceno.com.br são o mesmo site)
    const raiz = h => { const p = h.split('.'); return p.slice(/\.(com|net|org|gov|edu)\.[a-z]{2}$/.test(h) ? -3 : -2).join('.'); };
    const PAGTO = /hotmart|kiwify|eduzz|monetizze|perfectpay|cakto|wiapy|pepper|ticto|braip|greenn|kirvano|yampi|pay\.|checkout|linktr\.ee|wa\.me|whatsapp/i;
    const destino = hostDe(r.url());
    const desviou = destino && raiz(destino) !== raiz(hostDe(url)) && !PAGTO.test(destino);
    // página feita em app (React, Vercel, Lovable) não tem texto no código: não é cloaker
    const app = /id=["'](root|__next|app)["']|type=["']module["']|__NUXT__|data-reactroot/i.test(html);
    // cloaker: o robô vê uma página "de fachada" (manda para outro site, ou quase vazia sem ser app); a oferta real só aparece para quem clica no anúncio
    o.tipo_pagina = desviou || (texto.length < 400 && !app) ? 'Possível cloaker'
      : /vturb|converteai|pandavideo|player\.vimeo|vimeo\.com\/video|youtube\.com\/embed|wistia|<video/i.test(html) ? 'VSL' : texto.length > 12000 ? 'Texto longo' : 'Página curta';
    if (!o.preco) o.preco = fmtPreco(precoDe(texto));
    paginas++;
  } catch (e) { /* página lenta */ }
}
for (const o of [...todas]) if (soDescoberta(o) && o.tipo_pagina === 'Fora do ar' && nAtivos(o) < 5) { todas.splice(todas.indexOf(o), 1); ofertas.delete(o.chave); descartadas++; }
console.log(`Descartadas (loja grande, sem cara de low ticket, poucos anúncios ou página fora do ar): ${descartadas}`);

// ---------- descoberta: o que as ofertas boas vendem vira palavra nova ----------
const PARAR = new Set(['de','da','do','das','dos','e','em','com','para','pra','sem','que','o','a','os','as','um','uma','seu','sua','no','na','nos','nas','ao','por','mais','muito','já','hoje','agora','você','voce','zero','casa','forma','jeito','maneira','vida','dia','dias','mês','meses','ano','anos','tudo','todos','todas','bem','só','so','aqui','chegando','chegou','chega','novo','nova']);
const GENERICO = /^(v[ií]deos?|t[eé]cnicas?|passos?|avan[cç]ado|edi[cç][aã]o|m[eé]todos?|segredos?|dicas?|conte[uú]dos?|materiais?|informa[cç][oõ]es|resultados?|estrat[eé]gias?|ferramentas?|neg[oó]cio|neg[oó]cios|pessoas?|mulheres|homens|crian[cç]as|clientes?|produtos?|servi[cç]os?|ganhar|dinheiro|renda|sucesso|resultado|forma|jeito|maneira|vez|vida|casa|zero|whatsapp|instagram|facebook|acesso|clique|link|bônus|bonus|aula|aulas|curso|cursos|completo|completa|grátis|gratis|agora|hoje)$/;
const ADJ = /^(prontos?|prontas?|completos?|completas?|simples|fácil|facil|iniciantes?|profissional|profissionais|práticos?|praticos?|novos?|novas?|melhores?|incríveis|incriveis|exclusivos?|digitais?|online)$/;
const VERBO = /^(montar|fazer|criar|ganhar|vender|cuidar|usar|ter|ser|aprender|começar|comecar|trabalhar|conquistar|transformar|descobrir|saber|melhorar|aumentar)$/;
const contagem = new Map(); // termo -> {n, veio_de}
const padroes = [
  /(?:curso|apostila|ebook|e-book|guia|manual|moldes?|projetos?|kit|método|metodo|treinamento|aulas?|receitas?|modelos?|planilhas?)\s+(?:completo\s+|completa\s+|prático\s+|pratico\s+)?(?:de|da|do|para|pra|em)\s+([a-zà-úç]+(?:\s+[a-zà-úç]+){0,2})/gi,
  /aprenda\s+(?:a\s+|como\s+)?([a-zà-úç]+(?:\s+[a-zà-úç]+){0,2})/gi,
];
for (const o of todas.filter(boa)) {
  const achados = new Map();
  for (const ad of o.ads) { const texto = (ad.copy || '').toLowerCase(); const vistosAd = new Set();
  for (const re of padroes) for (const m of texto.matchAll(re)) {
    let ws = m[1].split(/\s+/).filter(Boolean);
    while (ws.length && PARAR.has(ws[0])) ws.shift();
    const corte = ws.findIndex(w => PARAR.has(w)); if (corte > 0) ws = ws.slice(0, corte); // "enfermagem para técnicos" -> "enfermagem"
    ws = ws.filter(w => !ADJ.test(w));
    if (ws.length === 1 && VERBO.test(ws[0])) continue; // "montar", "fazer"... sozinhos não dizem o nicho
    if (ws.some(w => /^(essa|esse|este|esta|isso|seus|suas|meu|minha|nosso|nossa|sua|seu|vc)$/.test(w))) continue;
    if (!ws.length || ws.every(w => PARAR.has(w) || GENERICO.test(w))) continue;
    if (ws.length === 1 && ws[0].length < 5) continue;
    const termo = ws.join(' ');
    if (termo.length < 4 || termo.length > 40 || GENERICO.test(termo)) continue;
    if (!vistosAd.has(termo)) { vistosAd.add(termo); achados.set(termo, (achados.get(termo) || 0) + 1); }
  } }
  for (const [t, n] of achados) { const c = contagem.get(t) || { n: 0, veio_de: o.descoberta_por || o.chave }; c.n += n; contagem.set(t, c); }
}
const novas = [...contagem.entries()].filter(([t, c]) => !jaExiste.has(slug(t)) && c.n >= 2).sort((a, b) => b[1].n - a[1].n).slice(0, NOVAS_POR_RODADA);
if (novas.length) await sb('palavras_chave?on_conflict=termo', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal',
  body: novas.map(([t, c]) => ({ termo: t, nicho: 'novo', ativo: true, origem: 'auto', veio_de: String(c.veio_de).slice(0, 80), nota: 0.5 })) });
console.log(`Descoberta: ${novas.length} palavras novas${novas.length ? ': ' + novas.map(n => n[0]).join(', ') : ''} · ${paginas} páginas lidas`);

// ---------- nota de cada palavra buscada: palavra que traz oferta boa ganha, a que só traz lixo é pausada ----------
const porTermo = new Map();
for (const o of todas) for (const a of o.ads) { const t = a.palavra_chave; if (!t || t.includes(':')) continue; const x = porTermo.get(t) || { boas: new Set(), todas: new Set() }; x.todas.add(o.chave); if (boa(o)) x.boas.add(o.chave); porTermo.set(t, x); }
for (const k of buscados) {
  const x = porTermo.get(k.termo) || { boas: new Set(), todas: new Set() };
  const buscas = (k.buscas || 0) + 1, achou = (k.achou || 0) + x.boas.size;
  const nota = Math.round(((k.nota || 0) * 0.6 + x.boas.size + x.todas.size * 0.1) * 100) / 100;
  const pausar = k.origem === 'auto' && buscas >= 3 && nota < 0.5;
  try { await sb(`palavras_chave?id=eq.${k.id}`, { method: 'PATCH', prefer: 'return=minimal', body: { buscas, achou, nota, ultima_busca: new Date().toISOString(), ...(pausar ? { ativo: false } : {}) } }); } catch (e) { console.log(`nota de "${k.termo}": ${e.message}`); }
}

for (const o of todas) { o.ads.sort((a, b) => b.criativos - a.criativos); if ((o.total ?? Math.max(o.vistos, o.criativos)) < 5) continue; const capa = o.ads.find(a => a.imagem_url) || o.ads.find(a => a.img); if (capa) { await salvarImagem(capa); o.imagem_url = capa.imagem_url || null; } if (!o.imagem_url) console.log(`sem capa ${o.chave}: ${o.ads.length} anúncios, ${o.ads.filter(a => a.img).length} com imagem`); }
// concorrentes: guarda a imagem de todo anúncio deles que ainda não tem (o link do Facebook expira)
for (const [, lista2] of porConcorrente) for (const id of lista2) await salvarImagem(anuncios.get(id), true);
await browser.close();

// ---------- grava ofertas ----------
for (const g of emLotes(todas, 100))
  await sb('ofertas?on_conflict=chave', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: g.map(o => ({
    chave: o.chave, tipo_funil: o.tipo_funil, anunciantes: [...o.anunciantes].slice(0, 10), primeiro_inicio: o.inicio,
    anuncios_ativos: o.total ?? Math.max(o.vistos, o.criativos), atualizado_em: new Date().toISOString(),
    nicho: (antes.get(o.chave)?.nicho && antes.get(o.chave).nicho !== 'novo') ? antes.get(o.chave).nicho : (o.nicho ?? antes.get(o.chave)?.nicho ?? null), destino: o.destino ?? antes.get(o.chave)?.destino ?? null,
    imagem_url: o.imagem_url || antes.get(o.chave)?.imagem_url || null,
    preco: o.preco ?? antes.get(o.chave)?.preco ?? null, copias: o.copias ?? null, tipo_pagina: o.tipo_pagina ?? antes.get(o.chave)?.tipo_pagina ?? null,
    descoberta_por: antes.get(o.chave)?.descoberta_por ?? o.descoberta_por ?? null,
    resubidas: (desde(o) && desde(o) <= diasAtras(5) && novosRecentes(o) >= 2) ? novosRecentes(o) : 0,
    pagina_id: o.pagina_id ?? antes.get(o.chave)?.pagina_id ?? null })) });

const ids = new Map();
for (const g of emLotes(todas.map(o => o.chave), 80)) for (const r of await sb(`ofertas?select=id,chave,anuncios_ativos,status,nicho&chave=in.(${lista(g)})`)) ids.set(r.chave, r);

const linhasAds = [], fotos = [], alertas = [];
for (const o of todas) {
  const r = ids.get(o.chave); if (!r) continue;
  fotos.push({ oferta_id: r.id, dia: HOJE, anuncios_ativos: r.anuncios_ativos });
  for (const a of o.ads) linhasAds.push({ id: a.id, oferta_id: r.id, anunciante: a.anunciante, ativo: true, inicio: a.inicio, criativos_iguais: a.criativos,
    formato: a.video ? 'video' : 'imagem', copy: a.copy, link: a.url || a.link, palavra_chave: a.palavra_chave, visto_em: HOJE, imagem_url: a.imagem_url || null });
  // radar: escalou / caiu (ofertas em Modelar ou de concorrentes vigiados)
  const ant = antes.get(o.chave), vigiada = r.status === 'modelar' || forcar.has(o.chave);
  if (ant && vigiada && ant.anuncios_ativos != null) {
    const dif = r.anuncios_ativos - ant.anuncios_ativos, lim = Math.max(3, Math.round(ant.anuncios_ativos * 0.2));
    if (Math.abs(dif) >= lim) alertas.push({ tipo: dif > 0 ? 'escalou' : 'caiu', oferta_id: r.id, imagem_url: o.imagem_url || null, link: o.chave.includes('.') ? `https://${o.chave}` : null,
      texto: `${o.chave} ${dif > 0 ? 'escalou' : 'caiu'}: ${ant.anuncios_ativos} → ${r.anuncios_ativos} anúncios ativos` });
  }
}
// radar geral: oferta grande (20+ anúncios, contagem completa) de qualquer nicho que cresceu 20%+ desde ontem.
// Compara com a última foto de ontem (não com a rodada de 6 h atrás) e avisa no máximo uma vez por dia por oferta.
{
  const ontem = diasAtras(1);
  const grandes = todas.filter(o => o.total && ids.get(o.chave) && ids.get(o.chave).anuncios_ativos >= 20 && boa(o) && !forcar.has(o.chave) && ids.get(o.chave).status !== 'modelar' && !(soDescoberta(o) && !ehLow(o)));
  const fotoOntem = new Map(), jaAvisou = new Set(alertas.map(a => a.oferta_id));
  for (const g of emLotes(grandes.map(o => ids.get(o.chave).id), 100)) {
    for (const r of await sb(`snapshots?select=oferta_id,anuncios_ativos&dia=eq.${ontem}&oferta_id=in.(${g.join(',')})`)) fotoOntem.set(r.oferta_id, r.anuncios_ativos);
    for (const r of await sb(`alertas?select=oferta_id&tipo=eq.escalou&criado_em=gte.${HOJE}T03:00:00Z&oferta_id=in.(${g.join(',')})`)) jaAvisou.add(r.oferta_id);
  }
  for (const o of grandes) {
    const r = ids.get(o.chave), antes1 = fotoOntem.get(r.id);
    if (antes1 == null || jaAvisou.has(r.id)) continue;
    const dif = r.anuncios_ativos - antes1;
    if (dif >= Math.max(5, Math.round(antes1 * 0.2))) alertas.push({ tipo: 'escalou', oferta_id: r.id, imagem_url: o.imagem_url || null,
      link: o.chave.includes('.') ? `https://${o.chave}` : null, texto: `${o.chave.startsWith('whatsapp:') ? [...o.anunciantes][0] + ' (X1)' : o.chave} escalou: ${antes1} → ${r.anuncios_ativos} anúncios ativos` });
  }
}
// concorrentes automáticos: oferta do nosso nicho com 10+ anúncios e 7+ dias vira concorrente vigiado (até 5 novos por rodada).
// Quem você tirou com "Parar de vigiar" não volta (a linha fica guardada como desligada).
{
  const ehNosso = o => NOSSO.test(o.ads.map(a => a.copy || '').join(' ')) || /t[aâ]ntr|toque|sentada|prazer|sexual|intim|orgasm|kama|pompoar/i.test(o.chave + ' ' + [...o.anunciantes].join(' '));
  const jaVigiados = new Set(concorrentes.map(c => c.busca));
  const novos = todas.filter(o => o.chave.includes('.') && !o.chave.startsWith('whatsapp:') && !jaVigiados.has(o.chave) && (o.total ?? nAtivos(o)) >= 10 && boa(o) && ehNosso(o) && ids.get(o.chave)?.status !== 'descartada')
    .sort((a, b) => (b.total ?? 0) - (a.total ?? 0)).slice(0, 5);
  if (novos.length) {
    const nomeDe = o => { const c = {}; for (const a of o.ads) c[a.anunciante] = (c[a.anunciante] || 0) + 1; return (Object.entries(c).sort((x, y) => y[1] - x[1])[0] || [o.chave])[0]; };
    await sb('concorrentes?on_conflict=busca', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal', body: novos.map(o => ({ nome: String(nomeDe(o)).slice(0, 80), busca: o.chave, ativo: true })) }).catch(e => console.log(`concorrentes automáticos: ${e.message}`));
    console.log(`Concorrentes automáticos: ${novos.map(o => o.chave).join(', ')}`);
  }
}
// concorrentes: criativos novos
for (const c of concorrentes) {
  if (!concorrenteTemHistorico.get(c.id)) continue; // 1ª vez: só aprende o que já existe
  for (const id of porConcorrente.get(c.id) || []) {
    if (jaVistos.has(id)) continue;
    const a = anuncios.get(id); if (!a) continue;
    if (!a.inicio || a.inicio < diasAtras(3)) continue; // anúncio antigo que o robô só viu agora não é criativo novo
    const r = ids.get(chaveOferta(a) || '');
    alertas.push({ tipo: 'novo_criativo', concorrente_id: c.id, oferta_id: r?.id || null, imagem_url: a.imagem_url || null,
      link: `https://www.facebook.com/ads/library/?id=${id}`, texto: `${c.nome} subiu um criativo novo: ${(a.copy || '').slice(0, 120)}` });
  }
}
for (const g of emLotes(linhasAds, 200)) await sb('anuncios?on_conflict=id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: g });
await sb('snapshots?on_conflict=oferta_id,dia', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: fotos });
const CAMPOS = ['tipo', 'oferta_id', 'concorrente_id', 'texto', 'imagem_url', 'link'];
if (alertas.length) await sb('alertas', { method: 'POST', prefer: 'return=minimal',
  body: alertas.slice(0, 200).map(al => Object.fromEntries(CAMPOS.map(c => [c, al[c] ?? null]))) }); // todas as linhas com as mesmas colunas

console.log(`Feito (${HOJE}): ${anuncios.size} anúncios, ${todas.length} ofertas, ${contar.length} contagens, ${subidas} imagens novas, ${alertas.length} alertas.`);
