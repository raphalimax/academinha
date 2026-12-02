# Configurar a sincronização no Supabase (uma vez, ~10 min)

1. Crie um projeto em supabase.com (plano grátis serve). Anote a região mais próxima (São Paulo).
2. **SQL Editor** → cole e rode `schema.sql` (cria as tabelas com RLS). Já tinha rodado uma versão antiga? Rode o arquivo inteiro de novo: é seguro e só cria o que falta (como `set_log`).
3. **Authentication → Sign In / Providers → Email**: deixe Email ligado e **desligue "Allow new users to sign up"**.
   Assim ninguém além de você consegue criar conta com a sua chave pública.
4. **Authentication → Users → Add user → Create new user**: seu e-mail + senha, marque "Auto confirm".
5. **Project Settings → API Keys**: copie a **URL do projeto** e a **chave pública** (`anon` ou `sb_publishable_…`).
   **Nunca** use a `service_role` / `sb_secret_…` no app (o app recusa se você colar).
6. No app, toque no ícone de nuvem → cole URL e chave, e-mail e senha → Entrar.
   Repita o passo 6 em cada aparelho. Bolinha verde = sincronizado; vermelha = erro (toque para ver).

## Por que a chave pública pode ficar no aparelho
Ela não é segredo: só identifica o projeto. Quem protege os dados é o RLS (cada linha só é lida/escrita
pelo `auth.uid()` dono) + cadastro fechado. Mesmo assim ela **não está no código**: fica só no
localStorage de cada aparelho, digitada por você.

## O que vai para o banco
| Tabela | Conteúdo |
|---|---|
| `exercise_state` | nota/carga e variação escolhida por exercício (última versão) |
| `done_log` | cada exercício marcado como feito, por dia (histórico de treinos) |
| `set_log` | séries registradas (kg × reps) por exercício e dia: alimenta o gráfico de evolução (histórico completo) |
| `checkin` | check-in de jiu-jitsu por dia (`activity = 'bjj'`). Quem já rodou o schema antes roda só `checkin.sql` |
| `note_history` | toda nota salva, com data (gerado por trigger; consulta pelo painel) |

O app continua salvando primeiro no aparelho; o envio é em segundo plano e fica numa fila se estiver sem rede.
Conflito: vale a alteração mais recente (por horário do aparelho). Marcações de "feito" são baixadas dos últimos 30 dias.

# Ligar o Strava (uma vez, ~10 min)

Precisa da sincronização acima funcionando. O segredo do Strava fica numa função do Supabase, nunca no app.

1. **strava.com/settings/api** → crie o app: nome `Academinha`, site `https://academinha.vercel.app`,
   **Authorization Callback Domain** `academinha.vercel.app`. Anote o **Client ID** e o **Client Secret**.
2. Supabase → **SQL Editor** → cole e rode `strava.sql` (cria `strava_tokens` e `strava_activities`).
3. Supabase → **Edge Functions → Deploy a new function → Via Editor**. Nome: `strava`.
   Apague o código de exemplo, cole `functions/strava/index.ts` e clique em **Deploy**.
4. Na função `strava` → **Details/Settings**: desligue **Verify JWT** (a função confere o seu login sozinha).
5. **Edge Functions → Secrets** → adicione `STRAVA_CLIENT_ID` e `STRAVA_CLIENT_SECRET` com os valores do passo 1.
6. No app: ícone de gráfico (Resumo da semana) → **Conectar Strava** → autorize, deixando marcada a opção de ver
   atividades privadas. A primeira busca traz os últimos 90 dias.

## Como funciona
- O app chama a função com o seu login do Supabase. A função troca o código do Strava por tokens, guarda em
  `strava_tokens` (sem acesso pelo app) e renova sozinha quando vencem.
- Calorias só vêm no detalhe de cada atividade: a função detalha até 25 por vez (limite do Strava é 100 chamadas
  a cada 15 min). Se a primeira busca tiver mais que isso, o resto vem nas próximas atualizações.
- Atualiza ao abrir o app (no máximo a cada 10 min) ou pelo botão **Atualizar**. **Desconectar** revoga o acesso
  no Strava e apaga tokens e atividades do banco.
- Calorias do relógio em musculação são estimativa pelo batimento e costumam errar para mais.
