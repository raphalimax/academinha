# Configurar a sincronização no Supabase (uma vez, ~10 min)

1. Crie um projeto em supabase.com (plano grátis serve). Anote a região mais próxima (São Paulo).
2. **SQL Editor** → cole e rode `schema.sql` (cria 4 tabelas com RLS). Se você já tinha rodado uma versão antiga, rode de novo: é seguro e só cria o que falta (`set_log`)..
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
| `note_history` | toda nota salva, com data (gerado por trigger; consulta pelo painel) |

O app continua salvando primeiro no aparelho; o envio é em segundo plano e fica numa fila se estiver sem rede.
Conflito: vale a alteração mais recente (por horário do aparelho). Marcações de "feito" são baixadas dos últimos 30 dias.
