# Narração dos vídeos com a voz Kokoro (grátis, roda no próprio robô).
#   python3 voz.py   -> lê trabalho/saida.json e grava trabalho/voz/<ad_id>.wav
# Voz feminina (pf_dora) para as ofertas femininas e masculina (pm_alex) para a OF3.
import json, os, re, sys
import soundfile as sf
from kokoro_onnx import Kokoro

DIR = 'trabalho'
MODELO = os.environ.get('KOKORO_MODELO', 'kokoro.onnx')
VOZES = os.environ.get('KOKORO_VOZES', 'voices.bin')

def falar(t):
    # pronúncia: o Kokoro lê melhor assim
    t = re.sub(r'R\$\s*20([,.]00)?', 'vinte reais', t)
    t = re.sub(r'R\$\s*30([,.]00)?', 'trinta reais', t)
    t = re.sub(r'R\$\s*37([,.]00)?', 'trinta e sete reais', t)
    t = re.sub(r'R\$\s*47([,.]00)?', 'quarenta e sete reais', t)
    t = re.sub(r'whats\s?app', 'uótsap', t, flags=re.I)
    t = re.sub(r'e-?books?', 'ibúks', t, flags=re.I)
    t = re.sub(r'videoaulas?', 'vídeo aulas', t, flags=re.I)
    t = re.sub(r'\+\s*(\d+)', r'mais de \1', t)
    t = re.sub(r'[\U0001F300-\U0001FAFF\u2600-\u27BF]', '', t)  # sem emoji
    return re.sub(r'\s+', ' ', t).strip()

saida = json.load(open(f'{DIR}/saida.json', encoding='utf-8'))
vids = [v for v in saida.get('variacoes', []) if v.get('formato') == 'video' and (v.get('narracao') or '').strip()]
if not vids:
    print('Nenhuma narração.'); sys.exit(0)
os.makedirs(f'{DIR}/voz', exist_ok=True)
k = Kokoro(MODELO, VOZES)
for v in vids:
    voz = 'pm_alex' if str(v.get('oferta')) == 'OF3' else 'pf_dora'
    audio, sr = k.create(falar(v['narracao']), voice=voz, speed=1.08, lang='pt-br')
    sf.write(f"{DIR}/voz/{v['ad_id']}.wav", audio, sr)
    print(f"Voz pronta: {v['ad_id']} ({voz}, {len(audio) / sr:.1f}s)")
