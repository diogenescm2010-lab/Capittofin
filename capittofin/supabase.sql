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

create table if not exists public.capittofin_payment_orders (
    order_nsu text primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    amount_cents integer not null check (amount_cents > 0),
    checkout_url text,
    status text not null default 'pending'
        check (status in ('pending', 'paid', 'failed', 'refunded')),
    transaction_nsu text unique,
    invoice_slug text,
    capture_method text,
    valid_until timestamptz not null,
    paid_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists capittofin_payment_orders_user_status_idx
    on public.capittofin_payment_orders (user_id, status, created_at desc);

alter table public.capittofin_payment_orders enable row level security;
revoke all on public.capittofin_payment_orders from anon, public, authenticated;
grant all on public.capittofin_payment_orders to service_role;

create or replace function public.apply_capittofin_payment(
    p_order_nsu text,
    p_amount_cents integer,
    p_transaction_nsu text,
    p_invoice_slug text,
    p_capture_method text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid;
    v_expected_amount integer;
    v_status text;
begin
    select user_id, amount_cents, status
    into v_user_id, v_expected_amount, v_status
    from public.capittofin_payment_orders
    where order_nsu = p_order_nsu
    for update;

    if not found then
        return false;
    end if;

    if v_expected_amount is distinct from p_amount_cents then
        return false;
    end if;

    if v_status = 'paid' then
        return true;
    end if;

    if v_status <> 'pending' then
        return false;
    end if;

    update public.capittofin_payment_orders
    set status = 'paid',
        transaction_nsu = p_transaction_nsu,
        invoice_slug = p_invoice_slug,
        capture_method = p_capture_method,
        paid_at = now(),
        updated_at = now()
    where order_nsu = p_order_nsu;

    update public.capittofin_access
    set subscription_status = 'active',
        current_period_end = greatest(coalesce(current_period_end, now()), now())
            + interval '1 month',
        updated_at = now()
    where user_id = v_user_id;

    if not found then
        raise exception 'CapittoFin access row not found for payment order';
    end if;

    return true;
end;
$$;

revoke all on function public.apply_capittofin_payment(text, integer, text, text, text)
    from public, anon, authenticated;
grant execute on function public.apply_capittofin_payment(text, integer, text, text, text)
    to service_role;