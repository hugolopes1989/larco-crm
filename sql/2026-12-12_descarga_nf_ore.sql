-- Fila de descarga: status "descarregando", ordem de chegada, ORE e volume NF x volume descarregado.
-- Bombeio: volume NF x volume bombeado.
-- Rodar uma vez em cada banco (Supabase da nuvem e servidor da Larco). Pode rodar de novo sem estragar nada.
--
-- Regra do volume: "litros" continua sendo o volume que conta (estoque, trânsito, painéis):
--   litros = volume descarregado, ou o volume da NF enquanto a descarga não foi medida.
-- Falta na descarga = litros_nf - litros_descarga.

begin;

-- ---------- Descargas ----------
alter table public.fila_descargas
  add column if not exists litros_nf numeric,
  add column if not exists litros_descarga numeric,
  add column if not exists ordem_chegada integer,
  add column if not exists ore text;

-- Histórico: o volume que existia era o da NF; nas finalizadas, assume descarregado = NF.
update public.fila_descargas set litros_nf = litros where litros_nf is null;
update public.fila_descargas set litros_descarga = litros where status = 'finalizado' and litros_descarga is null;

alter table public.fila_descargas drop constraint if exists fila_descargas_status_check;
alter table public.fila_descargas add constraint fila_descargas_status_check
  check (status in ('cadastro','aguardando','agendado','descarregando','finalizado'));

alter table public.fila_descargas drop constraint if exists fila_descargas_ore_check;
alter table public.fila_descargas add constraint fila_descargas_ore_check check (ore ~ '^[0-9]{1,8}$');

alter table public.fila_descargas drop constraint if exists fila_descargas_ordem_check;
alter table public.fila_descargas add constraint fila_descargas_ordem_check check (ordem_chegada between 1 and 999);

-- Trava contra volume digitado mil vezes maior (1.000 m³ por veículo).
alter table public.fila_descargas drop constraint if exists fila_litros_plausivel;
alter table public.fila_descargas add constraint fila_litros_plausivel check (litros between 0 and 1000000);
alter table public.fila_descargas drop constraint if exists fila_volumes_plausiveis;
alter table public.fila_descargas add constraint fila_volumes_plausiveis
  check (litros_nf between 0 and 1000000 and litros_descarga between 0 and 1000000);

-- ---------- Bombeio ----------
alter table public.fila_bombeios add column if not exists litros_nf numeric;
update public.fila_bombeios set litros_nf = litros where litros_nf is null;

-- ---------- Estoque ----------
alter table public.estoque_mov drop constraint if exists mov_litros_plausivel;
alter table public.estoque_mov add constraint mov_litros_plausivel check (abs(litros) <= 5000000) not valid;

-- ---------- Funções ----------
CREATE OR REPLACE FUNCTION public.fila_descarga_salvar(p jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id bigint := nullif(p->>'id','')::bigint; v_fil text := p->>'filial'; v_old record; v_st text := coalesce(nullif(p->>'status',''),'cadastro'); v_novo boolean := p ? 'litros_nf'; v_nf numeric; v_dsc numeric; v_l numeric; v_ore text := nullif(regexp_replace(coalesce(p->>'ore',''),'[^0-9]','','g'),''); v_ord int := nullif(p->>'ordem_chegada','')::int;
begin
  if v_id is not null then select * into v_old from public.fila_descargas where id = v_id; v_fil := v_old.filial; end if;
  if not private.pode_fila(v_fil) then raise exception 'Sem acesso a esta filial.'; end if;
  if nullif(p->>'terminal_id','') is not null and not exists (select 1 from public.terminais where id = (p->>'terminal_id')::bigint and filial = v_fil) then raise exception 'Terminal não é desta filial.'; end if;
  if v_novo then v_nf := nullif(p->>'litros_nf','')::numeric; v_dsc := nullif(p->>'litros_descarga','')::numeric;
  else v_nf := nullif(p->>'litros','')::numeric;
    if v_st = 'finalizado' then v_dsc := v_nf; elsif v_id is not null then v_dsc := v_old.litros_descarga; end if; end if;
  if coalesce(v_nf,0) <= 0 then raise exception 'Informe o volume da NF.'; end if;
  if v_dsc is not null and v_dsc <= 0 then raise exception 'Volume descarregado inválido.'; end if;
  if v_st = 'finalizado' and v_dsc is null then raise exception 'Para finalizar, informe o volume descarregado.'; end if;
  if v_ore is not null and length(v_ore) > 8 then raise exception 'O ORE tem no máximo 8 dígitos.'; end if;
  v_l := coalesce(v_dsc, v_nf);
  if v_st = 'finalizado' and nullif(p->>'terminal_id','') is null then raise exception 'Para finalizar, informe o terminal.'; end if;
  if v_id is null then
    v_id := nextval('public.fila_descargas_id_seq'::regclass);
    insert into public.fila_descargas (id, codigo, filial, terminal_id, placa, motorista, remetente, uf, produto, litros, litros_nf, litros_descarga, ordem_chegada, ore, nf, nf_emissao, nf_valor, frete_tipo, cte, frete_valor, apresentacao, descarga_em, status, obs)
    values (v_id, 'DSC-' || to_char(now(),'YYYY') || '-' || lpad(v_id::text, 5, '0'), v_fil, nullif(p->>'terminal_id','')::bigint, upper(nullif(trim(p->>'placa'),'')), nullif(trim(p->>'motorista'),''),
      upper(nullif(trim(p->>'remetente'),'')), upper(nullif(trim(p->>'uf'),'')), p->>'produto', v_l, v_nf, v_dsc, v_ord, v_ore, nullif(trim(p->>'nf'),''), nullif(p->>'nf_emissao','')::date,
      nullif(p->>'nf_valor','')::numeric, nullif(p->>'frete_tipo',''), nullif(trim(p->>'cte'),''), nullif(p->>'frete_valor','')::numeric,
      coalesce(nullif(p->>'apresentacao','')::timestamptz, now()),
      case when v_st = 'finalizado' then coalesce(nullif(p->>'descarga_em','')::timestamptz, now()) else nullif(p->>'descarga_em','')::timestamptz end, v_st, nullif(trim(p->>'obs'),''));
    insert into public.fila_eventos (tipo, ref_id, status, texto, quem_nome) values ('descarga', v_id, v_st, 'Descarga registrada', private.fila_nome());
  else
    update public.fila_descargas set terminal_id = nullif(p->>'terminal_id','')::bigint, placa = upper(nullif(trim(p->>'placa'),'')), motorista = nullif(trim(p->>'motorista'),''),
      remetente = upper(nullif(trim(p->>'remetente'),'')), uf = upper(nullif(trim(p->>'uf'),'')), produto = p->>'produto', litros = v_l, litros_nf = v_nf, litros_descarga = v_dsc, ordem_chegada = case when p ? 'ordem_chegada' then v_ord else ordem_chegada end, ore = case when p ? 'ore' then v_ore else ore end, nf = nullif(trim(p->>'nf'),''),
      nf_emissao = nullif(p->>'nf_emissao','')::date, nf_valor = nullif(p->>'nf_valor','')::numeric, frete_tipo = nullif(p->>'frete_tipo',''), cte = nullif(trim(p->>'cte'),''),
      frete_valor = nullif(p->>'frete_valor','')::numeric, apresentacao = coalesce(nullif(p->>'apresentacao','')::timestamptz, apresentacao),
      descarga_em = case when v_st = 'finalizado' then coalesce(nullif(p->>'descarga_em','')::timestamptz, descarga_em, now()) else nullif(p->>'descarga_em','')::timestamptz end,
      status = v_st, obs = nullif(trim(p->>'obs'),''), atualizado_por = auth.uid(), atualizado_em = now() where id = v_id;
    insert into public.fila_eventos (tipo, ref_id, status, texto, quem_nome)
    values ('descarga', v_id, v_st, case when v_old.status <> v_st then 'Etapa alterada' else 'Dados editados' end, private.fila_nome());
  end if;
  perform private.fila_sync_mov('descarga', v_id);
  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.fila_bombeio_salvar(p jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_t bigint := (p->>'terminal_id')::bigint; v_fil text; v_id bigint; v_mov bigint; v_d date := coalesce(nullif(p->>'data','')::date, private.dia_br(now()));
begin
  select filial into v_fil from public.terminais where id = v_t;
  if v_fil is null or not private.pode_fila(v_fil) then raise exception 'Sem acesso a este terminal.'; end if;
  if not exists (select 1 from private.estoque_itens() i where i.terminal_id = v_t and i.produto = p->>'produto') then raise exception 'Produto não controlado neste terminal.'; end if;
  if coalesce((p->>'litros')::numeric,0) <= 0 then raise exception 'Informe o volume.'; end if;
  if v_d > private.dia_br(now()) then raise exception 'Não dá para lançar em data futura.'; end if;
  insert into public.estoque_mov (data, terminal_id, produto, tipo, litros, justificativa, criado_por)
  values (v_d, v_t, p->>'produto', 'bombeio', (p->>'litros')::numeric, coalesce(nullif(trim(p->>'obs'),''), 'Bombeio'), auth.uid()) returning id into v_mov;
  insert into public.fila_bombeios (filial, terminal_id, produto, litros, litros_nf, data, obs, mov_id)
  values (v_fil, v_t, p->>'produto', (p->>'litros')::numeric, coalesce(nullif(p->>'litros_nf','')::numeric, (p->>'litros')::numeric), v_d, nullif(trim(p->>'obs'),''), v_mov) returning id into v_id;
  return v_id;
end $function$;

-- Só usuário logado chama as funções da fila e do estoque.
revoke execute on function public.fila_descarga_salvar(jsonb), public.fila_bombeio_salvar(jsonb) from anon, public;
grant execute on function public.fila_descarga_salvar(jsonb), public.fila_bombeio_salvar(jsonb) to authenticated;

commit;
