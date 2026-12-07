-- Conect Cell: dados da loja na nuvem (cada conta só vê os próprios dados)
create table if not exists public.registros (
  loja uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tabela text not null check (tabela in ('os','pecas','caixa','config')),
  id text not null,
  dados jsonb not null,
  apagado boolean not null default false,
  atualizado timestamptz not null default now(),
  primary key (loja, tabela, id)
);
create index if not exists registros_atualizado on public.registros (loja, atualizado);

create or replace function public.registros_tocar() returns trigger language plpgsql as $$
begin new.atualizado := clock_timestamp(); return new; end $$;
drop trigger if exists registros_tocar on public.registros;
create trigger registros_tocar before insert or update on public.registros
  for each row execute function public.registros_tocar();

alter table public.registros enable row level security;
drop policy if exists "ler os proprios" on public.registros;
drop policy if exists "criar os proprios" on public.registros;
drop policy if exists "alterar os proprios" on public.registros;
create policy "ler os proprios" on public.registros for select to authenticated using (loja = auth.uid());
create policy "criar os proprios" on public.registros for insert to authenticated with check (loja = auth.uid());
create policy "alterar os proprios" on public.registros for update to authenticated using (loja = auth.uid()) with check (loja = auth.uid());
revoke all on public.registros from anon;
grant select, insert, update on public.registros to authenticated;
