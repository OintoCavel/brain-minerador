# brain-minerador

Robô que lê a Biblioteca de Anúncios do Facebook (Brasil, só anúncios ativos) 4 vezes por dia e grava as ofertas no banco do Brain.

- Não tem nenhuma chave aqui. O endereço do banco e a chave ficam nos **Secrets** do GitHub (Settings → Secrets and variables → Actions): `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY`.
- Roda só no horário agendado ou pelo botão "Run workflow". Ninguém de fora consegue rodar com as chaves.
- Descobre palavras novas sozinho: o que as ofertas boas vendem vira a próxima busca; palavra que só traz lixo é pausada.
