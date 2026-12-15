create table if not exists public.capittofin_data (
    user_id uuid primary key references auth.users (id) on delete cascade,
    data jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now()
);

create table if not exists public.capittofin_access (
    user_id uuid primary key references auth.users (id) on delete cascade,
    trial_started_at timestamptz not null default now(),
    subscription_status text not null default 'inactive'
        check (subscription_status in ('inactive', 'active', 'canceled', 'past_due')),
    current_period_end timestamptz,
    updated_at timestamptz not null default now()
);

alter table public.capittofin_access enable row level security;

revoke all on public.capittofin_access from anon, public;
grant select on public.capittofin_access to authenticated;

drop policy if exists "Users read their own CapittoFin access" on public.capittofin_access;
create policy "Users read their own CapittoFin access"
    on public.capittofin_access
    for select
    to authenticated
    using ((select auth.uid()) = user_id);

insert into public.capittofin_access (user_id, trial_started_at)
select id, created_at
from auth.users
on conflict (user_id) do nothing;

create or replace function public.handle_new_capittofin_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.capittofin_access (user_id, trial_started_at)
    values (new.id, new.created_at)
    on conflict (user_id) do nothing;
    return new;
end;
$$;

drop trigger if exists on_auth_user_created_capittofin on auth.users;
create trigger on_auth_user_created_capittofin
    after insert on auth.users
    for each row
    execute function public.handle_new_capittofin_user();

create or replace function public.has_capittofin_access(target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1
        from public.capittofin_access
        where user_id = target_user_id
          and (
              subscription_status = 'active'
              and (current_period_end is null or current_period_end > now())
              or (
                  subscription_status <> 'active'
                  and trial_started_at + interval '1 minute' > now()
              )
          )
    );
$$;

alter table public.capittofin_data enable row level security;

revoke all on public.capittofin_data from anon, public;
grant select, insert, update on public.capittofin_data to authenticated;

drop policy if exists "Users manage their own CapittoFin data" on public.capittofin_data;
create policy "Users manage their own CapittoFin data"
    on public.capittofin_data
    for all
    to authenticated
    using (
        (select auth.uid()) = user_id
        and public.has_capittofin_access(user_id)
    )
    with check (
        (select auth.uid()) = user_id
        and public.has_capittofin_access(user_id)
    );