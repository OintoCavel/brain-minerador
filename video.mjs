// Monta o vídeo animado (9:16, ~13 s) de cada variação de vídeo: gancho, benefícios, preço e CTA.
// Desenha a animação numa página e grava quadro a quadro (Playwright) e junta com o ffmpeg.
//   node video.mjs   -> lê trabalho/saida.json e grava trabalho/videos/<ad_id>.mp4
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const DIR = 'trabalho', FPS = 30, DUR_MIN = 13, W = 540, H = 960; // grava em 540x960 e o ffmpeg sobe para 1080x1920
const TEMAS = { OF1: ['#3a0d1f', '#8e1b3a', '#ffd36e'], OF3: ['#0e1a2b', '#173d63', '#36e0a0'], OF7: ['#2b0f3a', '#6c1f7d', '#ffd36e'], OF14: ['#2a1206', '#7a3311', '#ffd36e'] };
const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function pagina(v) {
  const [a, b, d] = TEMAS[v.oferta] || TEMAS.OF1;
  const linhas = (v.texto_na_imagem || []).filter(Boolean);
  const preco = (linhas.find(l => /R\$\s*\d/.test(l)) || 'Apenas R$ 20').replace(/R\$\s+/, 'R$\u00a0');
  const cta = linhas.find(l => /quero|toque|saiba|receb[ae]r? agora|chama/i.test(l)) || 'Toque em "Saiba mais"';
  const beneficios = linhas.filter(l => l !== preco && l !== cta && !/antes de pagar/i.test(l) && !/R\$\s*\d/.test(l) && l.trim().toUpperCase() !== String(v.gancho).trim().toUpperCase()).slice(0, 3);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0}body{width:${W}px;height:${H}px;overflow:hidden;font-family:"DejaVu Sans",Arial,sans-serif;color:#fff;background:radial-gradient(120% 90% at 50% 20%,${b},${a} 70%)}
  body::before{content:"";position:absolute;width:700px;height:700px;left:-80px;top:-120px;border-radius:50%;background:radial-gradient(circle,${d}33,transparent 60%);animation:luz 13s linear both}
  @keyframes luz{to{transform:translate(160px,640px)}}
  .g{position:absolute;left:30px;right:30px;top:120px;font-weight:900;font-size:50px;line-height:1.08;text-align:center;text-transform:uppercase;text-shadow:0 4px 18px rgba(0,0,0,.45);animation:entra 3s both}
  .g b{color:${d}}
  @keyframes entra{0%{opacity:0;transform:scale(1.35)}12%{opacity:1;transform:scale(.96)}18%{transform:scale(1)}85%{opacity:1;transform:translateY(0)}100%{opacity:1;transform:translateY(-70px) scale(.8)}}
  .l{position:absolute;left:40px;right:40px;top:300px;display:grid;gap:14px}
  .l div{font-size:24px;font-weight:700;padding:12px 16px;border-radius:14px;background:rgba(0,0,0,.28);border:2px solid rgba(255,255,255,.12);opacity:0;animation:item .6s both}
  .l div::before{content:"✓ ";color:${d}}
  @keyframes item{from{opacity:0;transform:translateX(-60px)}to{opacity:1;transform:none}}
  .p{position:absolute;left:50%;top:640px;transform:translateX(-50%);white-space:nowrap;text-align:center;padding:16px 30px;border-radius:22px;background:${d};color:#1a0d00;font-weight:900;font-size:46px;box-shadow:0 10px 40px rgba(0,0,0,.4);opacity:0;animation:pulo .7s 8s both}
  .p small{display:block;font-size:19px;font-weight:800;margin-top:2px}
  @keyframes pulo{0%{opacity:0;transform:translateX(-50%) scale(.3)}70%{opacity:1;transform:translateX(-50%) scale(1.08)}100%{opacity:1;transform:translateX(-50%) scale(1)}}
  .c{position:absolute;left:50px;right:50px;bottom:60px;text-align:center;padding:20px;border-radius:999px;background:#25d366;color:#05301a;font-weight:900;font-size:28px;opacity:0;animation:cta .6s 10.6s both, bate 1s 11.2s infinite}
  @keyframes cta{from{opacity:0;transform:translateY(40px)}to{opacity:1;transform:none}}@keyframes bate{50%{transform:scale(1.05)}}
  </style></head><body>
  <div class="g">${esc(v.gancho).replace(/(\S+[.!?…]?)$/, '<b>$1</b>')}</div>
  <div class="l">${beneficios.map((x, i) => `<div style="animation-delay:${3.3 + i * 1.1}s">${esc(x.replace(/^[✓✔•\-\s]+/, ''))}</div>`).join('')}</div>
  <div class="p">${esc(preco)}<small>Receba no WhatsApp antes de pagar</small></div>
  <div class="c">${esc(cta)}</div></body></html>`;
}

const saida = JSON.parse(fs.readFileSync(`${DIR}/saida.json`, 'utf8'));
const vids = (saida.variacoes || []).filter(v => v.formato === 'video' && v.gancho);
if (!vids.length) { console.log('Nenhuma variação de vídeo.'); process.exit(0); }
fs.mkdirSync(`${DIR}/videos`, { recursive: true });
const nav = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
for (const v of vids) {
  const pg = await nav.newPage({ viewport: { width: W, height: H } });
  await pg.setContent(pagina(v));
  await pg.evaluate(() => document.getAnimations().forEach(a => a.pause()));
  const wav = `${DIR}/voz/${v.ad_id}.wav`, temVoz = fs.existsSync(wav);
  const durVoz = temVoz ? Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav]).toString().trim()) || 0 : 0;
  const DUR = Math.min(40, Math.max(DUR_MIN, Math.ceil(durVoz + 1.2)));
  const pasta = `${DIR}/q-${v.ad_id}`; fs.mkdirSync(pasta, { recursive: true });
  for (let f = 0; f < FPS * DUR; f++) {
    await pg.evaluate(ms => document.getAnimations().forEach(a => { a.currentTime = ms; }), (f * 1000) / FPS);
    await pg.screenshot({ path: `${pasta}/${String(f).padStart(4, '0')}.png` });
  }
  await pg.close();
  const audio = temVoz ? ['-i', wav, '-filter_complex', `[1:a]loudnorm=I=-15:TP=-1.5,apad[a]`, '-map', '0:v', '-map', '[a]', '-c:a', 'aac', '-b:a', '160k', '-t', String(DUR)] : [];
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', `${pasta}/%04d.png`, ...audio, '-vf', 'scale=1080:1920:flags=lanczos', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', `${DIR}/videos/${v.ad_id}.mp4`]);
  fs.rmSync(pasta, { recursive: true, force: true });
  console.log(`Vídeo pronto: ${v.ad_id} (${DUR}s${temVoz ? ', com voz' : ', sem voz'})`);
}
await nav.close();
