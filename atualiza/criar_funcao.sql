-- Larco CRM · Atualiza SICOF pelo CRM (rodar UMA vez no SQL Editor do Supabase, projeto "Larco CRM")
-- Só o usuário com perfil supervisor consegue usar. Se vierem menos de 30 pedidos de hoje, não mexe em nada.
create or replace function public.atualizar_sicof(p_linhas jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_lote text; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; n int; np int; r jsonb;
begin
  if not exists (select 1 from public.usuarios u where u.id = auth.uid() and u.perfil = 'supervisor') then
    raise exception 'Só o supervisor pode atualizar o SICOF.';
  end if;
  if jsonb_typeof(p_linhas) <> 'array' then raise exception 'Dados inválidos.'; end if;
  select count(*) filter (where x->>'tipo' = 'P' and to_date(x->>'data','DD/MM/YYYY') = v_hoje) into np
  from jsonb_array_elements(p_linhas) x;
  if np < 30 then
    raise exception 'Vieram só % pedidos de hoje do SICOF. Parece que o Qlik não carregou direito; nada foi alterado.', np;
  end if;
  v_lote := 'SICOF|' || to_char(now() at time zone 'America/Sao_Paulo','YYYYMMDD|HH24MI') || '|CRM';
  insert into staging.sicof (lote, tipo, data, filial, cnpj, material, pedido, situacao, volume, faturado)
  select v_lote, x->>'tipo', to_date(x->>'data','DD/MM/YYYY'), x->>'filial', regexp_replace(x->>'cnpj','\D','','g'), x->>'material',
         nullif(x->>'pedido',''), nullif(x->>'situacao',''), coalesce((x->>'volume')::numeric,0), coalesce((x->>'faturado')::numeric,0)
  from jsonb_array_elements(p_linhas) x;
  get diagnostics n = row_count;
  r := private.atualiza_fechar(v_lote, v_hoje, now());
  return jsonb_build_object('lote', v_lote, 'linhas', n) || coalesce(r, '{}'::jsonb);
end $$;
revoke all on function public.atualizar_sicof(jsonb) from public, anon;
grant execute on function public.atualizar_sicof(jsonb) to authenticated;
