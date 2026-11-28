"use client";

import { Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { DesenhoEsquadria } from "@/components/desenho-esquadria";
import { AreaTexto, Selecao } from "@/components/formulario";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { gerarDescricao, valoresDoTemplate } from "@/lib/dominio/descricao-item";
import type { TipoDesenho } from "@/lib/dominio/desenho";
import { resolverDesenhoDoItem, type TamanhoDoDesenho } from "@/lib/dominio/desenho-item";
import { areaM2, pontosBaseParaPercentual } from "@/lib/dominio/preco";
import { formatarMoeda } from "@/lib/formatadores";
import { aoColarMoeda, centavosParaCampo, mascararMoeda } from "@/lib/formatadores/mascaras";

import { desenhoDaTipologiaParaTelaAcao } from "@/modules/tipologias/actions/desenho";
import { SalvarComoTipologia } from "@/modules/tipologias/components/salvar-como-tipologia";
import type { TIPOS_DESENHO } from "@/modules/tipologias/schemas";

import { calcularPreviaDoItem, salvarItem } from "../actions/estrutura";
import { enviarDesenhoDoItem } from "./desenho-envio";
import { DesenhoPersonalizado } from "./desenho-personalizado";
import { ROTULO_MODO_PRECO, MODOS_PRECO } from "../schemas";
import type { ItemSer, OpcoesEditor } from "../tipos";

type LinhaMedida = { chave: string; largura: string; altura: string; quantidade: string; local: string };
let contador = 0;
const novaChave = () => `m${++contador}`;

type Props = {
  aberto: boolean;
  aoFechar: () => void;
  propostaId: string;
  opcaoId: string;
  grupoId: string | null;
  grupos: { id: string; nome: string }[];
  opcoesDaProposta: { id: string; nome: string }[];
  item: ItemSer | null;
  opcoes: OpcoesEditor;
  descricoesMaiusculas: boolean;
  aoSalvar: () => void;
};

type Previa = { ok: true; preco: number; custo: number | null; markupPb: number | null; aviso: string | null; modo: string } | { ok: false; erro: string };

const inteiro = (t: string) => (/^\d+$/.test(t.trim()) ? Number(t.trim()) : null);

export function DialogoItem({ aberto, aoFechar, propostaId, opcaoId, grupoId, grupos, opcoesDaProposta, item, opcoes, descricoesMaiusculas, aoSalvar }: Props) {
  // Enquanto salva o item ou envia a imagem o diálogo NÃO fecha (Esc, clique fora e X incluídos): fechar no meio perderia o aviso de falha.
  const [ocupado, setOcupado] = useState(false);
  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !ocupado && aoFechar()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{item ? "Editar item" : "Novo item"}</DialogTitle>
          <DialogDescription>Escolha a tipologia, as medidas e como calcular o preço. A descrição técnica é gerada sozinha e pode ser editada.</DialogDescription>
        </DialogHeader>
        {/* O formulário só monta com o diálogo aberto: cada abertura começa do estado certo. */}
        {aberto ? <FormItem {...{ aoFechar, propostaId, opcaoId, grupoId, grupos, opcoesDaProposta, item, opcoes, descricoesMaiusculas, aoSalvar }} aoOcupar={setOcupado} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function FormItem({ aoFechar, propostaId, opcaoId, grupoId, grupos, opcoesDaProposta, item, opcoes, descricoesMaiusculas, aoSalvar, aoOcupar }: Omit<Props, "aberto"> & { aoOcupar: (ocupado: boolean) => void }) {
  const [tipologiaId, setTipologiaId] = useState(item?.tipologiaId ?? "");
  const [linhaId, setLinhaId] = useState(item?.linhaId ?? "");
  const [acabamentoId, setAcabamentoId] = useState(item?.acabamentoId ?? "");
  const [tipoVidroId, setTipoVidroId] = useState(item?.tipoVidroId ?? "");
  const [espessura, setEspessura] = useState(item?.espessuraVidroMm ? String(item.espessuraVidroMm) : "");
  const [folhas, setFolhas] = useState(item?.folhas ? String(item.folhas) : "");
  const [faces, setFaces] = useState(item?.faces ? String(item.faces) : "");
  const [torres, setTorres] = useState(item?.torresCm ? String(item.torresCm) : "");
  const [opcaoEscolhida, setOpcaoEscolhida] = useState(item?.opcaoId ?? opcaoId);
  const [grupoEscolhido, setGrupoEscolhido] = useState(item?.grupoId ?? grupoId ?? "");
  const [medidas, setMedidas] = useState<LinhaMedida[]>(() =>
    item && item.medidas.length > 0
      ? item.medidas.map((m) => ({ chave: novaChave(), largura: String(m.larguraMm), altura: String(m.alturaMm), quantidade: String(m.quantidade), local: m.local ?? "" }))
      : [{ chave: novaChave(), largura: "", altura: "", quantidade: "1", local: "" }],
  );
  const [descricao, setDescricao] = useState(item?.descricao ?? "");
  const [descricaoEditada, setDescricaoEditada] = useState(item?.descricaoEditada ?? false);
  const [local, setLocal] = useState(item?.local ?? "");
  const [observacoes, setObservacoes] = useState(item?.observacoes ?? "");
  const [modo, setModo] = useState<(typeof MODOS_PRECO)[number]>(item?.modoPreco ?? "MANUAL");
  const [valorManual, setValorManual] = useState(item?.valorManualCentavos ? centavosParaCampo(item.valorManualCentavos) : "");
  const [markup, setMarkup] = useState(item?.markupPb != null ? pontosBaseParaPercentual(item.markupPb) : "");
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [errosCampo, setErrosCampo] = useState<Record<string, string>>({});
  /** Imagem personalizada atual (a prévia ao lado e o cartão usam esta em vez do desenho automático). */
  const [personalizado, setPersonalizado] = useState<{ url: string | null } | null>(item?.desenho ? { url: item.desenho.url } : null);
  /** Link da imagem de cada tipologia já pedida (o do item aberto vem pronto da página; os outros, sob demanda ao trocar a tipologia). */
  const [urlsDasTipologias, setUrlsDasTipologias] = useState<Record<string, string | null>>(item?.tipologiaId && item.desenhoDaTipologia ? { [item.tipologiaId]: item.desenhoDaTipologia.url } : {});
  const [criandoTipologia, setCriandoTipologia] = useState(false);
  const [salvandoItem, iniciar] = useTransition();
  const pedido = useRef(0);
  /** Id do item: o do item que está sendo editado ou, depois do primeiro "Salvar" de um item novo, o que acabou de ser criado (salvar de novo ATUALIZA, nunca duplica). */
  const [itemId, setItemId] = useState<string | null>(item?.id ?? null);
  const [tamanhoDesenho, setTamanhoDesenho] = useState<TamanhoDoDesenho>(item?.tamanhoDesenho ?? "NORMAL");
  /** Item novo: imagem escolhida que ainda não foi enviada (fica no cliente com prévia local). */
  const [imagemPendente, setImagemPendente] = useState<File | null>(null);
  const [avisoDeDesenho, setAvisoDeDesenho] = useState<string | null>(null);
  const [enviandoImagem, setEnviandoImagem] = useState(false);
  const [ocupadoDoDesenho, setOcupadoDoDesenho] = useState(false);
  const salvandoRef = useRef(false); // trava de duplo clique (o estado só muda depois do próximo desenho da tela)
  const ocupado = salvandoItem || enviandoImagem || ocupadoDoDesenho || criandoTipologia;
  useEffect(() => {
    aoOcupar(ocupado);
  }, [ocupado, aoOcupar]);
  const mudarPrevia = useCallback((url: string | null, tem: boolean) => setPersonalizado(tem ? { url } : null), []);
  const imagemEnviada = useCallback(() => {
    setImagemPendente(null);
    setAvisoDeDesenho(null);
  }, []);

  const tipologia = opcoes.tipologias.find((t) => t.id === tipologiaId) ?? null;
  const nome = (lista: { id: string; nome: string }[], id: string) => lista.find((x) => x.id === id)?.nome ?? null;

  const medidasLidas = useMemo(() => {
    const lidas = medidas.map((m) => ({ larguraMm: inteiro(m.largura), alturaMm: inteiro(m.altura), quantidade: inteiro(m.quantidade), local: m.local }));
    const ok = lidas.every((m) => m.larguraMm && m.alturaMm && m.quantidade);
    return { ok, lidas: lidas as { larguraMm: number; alturaMm: number; quantidade: number; local: string }[] };
  }, [medidas]);

  /** Descrição gerada pelo template da tipologia com o que já foi escolhido (nada é inventado: o que falta fica em branco). */
  const gerada = useMemo(() => {
    if (!tipologia || !medidasLidas.ok) return null;
    const f = inteiro(folhas);
    const fa = inteiro(faces);
    const r = gerarDescricao(
      tipologia.templateDescricao,
      valoresDoTemplate({ folhas: f, faces: fa, torresCm: inteiro(torres), linha: nome(opcoes.linhas, linhaId), tipoVidro: nome(opcoes.tiposVidro, tipoVidroId), espessuraMm: inteiro(espessura), acabamento: nome(opcoes.acabamentos, acabamentoId) }),
      medidasLidas.lidas,
    );
    return { texto: descricoesMaiusculas ? r.texto.toUpperCase() : r.texto, faltando: r.faltando };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tipologia, medidasLidas, folhas, faces, linhaId, tipoVidroId, espessura, acabamentoId, torres, descricoesMaiusculas]);

  // Enquanto a descrição não foi editada à mão, acompanha o template (derivado: sem efeito).
  const descricaoAtual = descricaoEditada || !gerada ? descricao : gerada.texto;

  function entradaDoServidor() {
    return {
      id: itemId,
      propostaId,
      opcaoId: opcaoEscolhida,
      grupoId: grupoEscolhido || null,
      tipologiaId: tipologiaId || null,
      linhaId: linhaId || null,
      acabamentoId: acabamentoId || null,
      tipoVidroId: tipoVidroId || null,
      espessuraVidroMm: espessura,
      folhas,
      faces,
      torresCm: torres,
      descricao: descricaoAtual,
      descricaoEditada,
      local,
      observacoes,
      modoPreco: modo,
      // O tamanho só vai quando há imagem (com ou sem imagem pendente): sem imagem a configuração do item não é tocada.
      ...(personalizado || imagemPendente ? { tamanhoDesenho } : {}),
      valorManual,
      markup: modo === "COMPOSICAO" ? markup : "",
      medidas: medidasLidas.lidas.map((m) => ({ larguraMm: m.larguraMm, alturaMm: m.alturaMm, quantidade: m.quantidade, local: m.local })),
    };
  }

  // Prévia do preço no servidor (com pequeno atraso para não consultar a cada tecla).
  const chaveDaPrevia = JSON.stringify([modo, tipologiaId, linhaId, acabamentoId, tipoVidroId, espessura, folhas, medidasLidas.ok ? medidasLidas.lidas : null, valorManual, markup]);
  useEffect(() => {
    if (!medidasLidas.ok) return;
    const numero = ++pedido.current;
    const espera = setTimeout(async () => {
      const r = await calcularPreviaDoItem(entradaDoServidor());
      if (numero !== pedido.current) return;
      if (r.ok && r.dados && "ok" in r.dados && r.dados.ok) setPrevia({ ok: true, preco: r.dados.precoTotalCentavos, custo: r.dados.custoEstimadoCentavos, markupPb: r.dados.markupPb, aviso: r.dados.aviso, modo: r.dados.modoPreco });
      else setPrevia({ ok: false, erro: r.ok ? "Não foi possível calcular." : r.erro });
    }, 450);
    return () => clearTimeout(espera);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chaveDaPrevia]);

  function escolherTipologia(id: string) {
    setTipologiaId(id);
    const t = opcoes.tipologias.find((x) => x.id === id);
    if (t) {
      setFolhas(t.opcoesFolhas.length > 0 ? String(t.opcoesFolhas.includes(Number(folhas)) ? folhas : t.opcoesFolhas[0]) : "");
      if (modo === "MANUAL" && !valorManual) setModo("MANUAL");
    }
    setDescricaoEditada(false);
    // Tipologia com desenho: o link da imagem vem sob demanda (o componente de cliente não recebe função do servidor; chama a ação).
    if (t?.desenho && !(id in urlsDasTipologias)) {
      void desenhoDaTipologiaParaTelaAcao({ tipologiaId: id }).then((r) => {
        setUrlsDasTipologias((atual) => ({ ...atual, [id]: r.ok ? (r.dados?.url ?? null) : null }));
      });
    }
  }

  function salvar() {
    // Duas chamadas seguidas (duplo clique, Enter) não salvam duas vezes: a segunda é ignorada.
    if (salvandoRef.current || ocupado) return;
    setErro(null);
    setErrosCampo({});
    if (!medidasLidas.ok) {
      setErro("Preencha largura, altura e quantidade de todas as medidas (números inteiros; largura e altura em milímetros).");
      return;
    }
    salvandoRef.current = true;
    iniciar(async () => {
      try {
        const r = await salvarItem(entradaDoServidor());
        if (!r.ok) {
          setErro(r.erro);
          setErrosCampo(r.campos ?? {});
          return;
        }
        // O item está salvo. Daqui em diante salvar de novo atualiza ESTE item.
        const id = r.dados?.id ?? itemId;
        if (id) setItemId(id);
        aoSalvar();
        if (imagemPendente && id) {
          setAvisoDeDesenho(null);
          setEnviandoImagem(true);
          const envio = await enviarDesenhoDoItem({ propostaId, itemId: id, arquivo: imagemPendente, temAnterior: false });
          setEnviandoImagem(false);
          if (!envio.ok) {
            // O item NUNCA se perde: fica salvo, o diálogo continua aberto e a pessoa pode tentar enviar de novo.
            setAvisoDeDesenho("O item foi salvo, mas o desenho não foi enviado. Tente de novo.");
            return;
          }
          setImagemPendente(null);
          toast.success("Item salvo e desenho personalizado enviado.");
        } else {
          toast.success(r.mensagem ?? "Item salvo.");
        }
        aoFechar();
      } finally {
        salvandoRef.current = false;
      }
    });
  }

  const previaVisivel = medidasLidas.ok ? previa : null;
  const desenho = tipologia ? (tipologia.tipoDesenho as TipoDesenho) : "GENERICO";
  /** Desenho guardado na tipologia escolhida (vale enquanto o item não tiver imagem própria). */
  const herdado = tipologia?.desenho ? { anexoId: tipologia.desenho.anexoId, tamanho: tipologia.desenho.tamanho, url: urlsDasTipologias[tipologia.id] ?? null } : null;
  // UMA decisão (item > tipologia > automático), a mesma do snapshot e dos PDFs.
  const mostrado = resolverDesenhoDoItem({
    tipoDesenho: desenho,
    folhas: inteiro(folhas),
    desenhoImagem: personalizado ? { url: personalizado.url } : null,
    tamanhoDesenho: tamanhoDesenho,
    desenhoDaTipologia: herdado ? { imagem: { url: herdado.url }, tamanho: herdado.tamanho } : null,
  });
  const urlDaPrevia = mostrado.tipo === "imagem" ? mostrado.imagem.url : null;
  const primeira = medidasLidas.ok ? medidasLidas.lidas[0] : { larguraMm: 2000, alturaMm: 1200 };
  const temFaces = tipologia?.templateDescricao.includes("{FACES}");
  const temTorres = tipologia?.templateDescricao.includes("{TORRES_CM}");

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm sm:col-span-2">
            Tipologia
            <Selecao value={tipologiaId} onChange={(e) => escolherTipologia(e.target.value)} aria-label="Tipologia">
              <option value="">Sem tipologia (item livre)</option>
              {opcoes.tipologias.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.nome}
                </option>
              ))}
            </Selecao>
          </label>
          <label className="grid gap-1 text-sm">
            Linha de alumínio
            <Selecao value={linhaId} onChange={(e) => setLinhaId(e.target.value)} aria-label="Linha de alumínio">
              <option value="">—</option>
              {opcoes.linhas.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.nome}
                </option>
              ))}
            </Selecao>
          </label>
          <label className="grid gap-1 text-sm">
            Acabamento
            <Selecao value={acabamentoId} onChange={(e) => setAcabamentoId(e.target.value)} aria-label="Acabamento">
              <option value="">—</option>
              {opcoes.acabamentos.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.nome}
                </option>
              ))}
            </Selecao>
          </label>
          <label className="grid gap-1 text-sm">
            Vidro
            <Selecao value={tipoVidroId} onChange={(e) => setTipoVidroId(e.target.value)} aria-label="Tipo de vidro">
              <option value="">—</option>
              {opcoes.tiposVidro.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.nome}
                </option>
              ))}
            </Selecao>
          </label>
          <label className="grid gap-1 text-sm">
            Espessura do vidro
            <Selecao value={espessura} onChange={(e) => setEspessura(e.target.value)} aria-label="Espessura do vidro">
              <option value="">—</option>
              {opcoes.espessuras.map((mm) => (
                <option key={mm} value={mm}>
                  {mm} mm
                </option>
              ))}
            </Selecao>
          </label>
          {tipologia && tipologia.opcoesFolhas.length > 0 ? (
            <label className="grid gap-1 text-sm">
              Folhas
              <Selecao value={folhas} onChange={(e) => setFolhas(e.target.value)} aria-label="Folhas">
                {tipologia.opcoesFolhas.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Selecao>
            </label>
          ) : null}
          {temFaces ? (
            <label className="grid gap-1 text-sm">
              Faces
              <Input inputMode="numeric" value={faces} maxLength={2} onChange={(e) => setFaces(e.target.value)} aria-label="Faces" />
            </label>
          ) : null}
          {temTorres ? (
            <label className="grid gap-1 text-sm">
              Torres (cm)
              <Input inputMode="numeric" value={torres} maxLength={3} onChange={(e) => setTorres(e.target.value)} aria-label="Torres em centímetros" />
            </label>
          ) : null}
        </div>
        <div className="hidden rounded-lg border p-2 sm:block" aria-hidden>
          {urlDaPrevia ? (
            // eslint-disable-next-line @next/next/no-img-element -- URL assinada e temporária do Storage (ou prévia local)
            <img src={urlDaPrevia} alt="" className="aspect-[4/3] w-full bg-white object-contain" />
          ) : (
            <DesenhoEsquadria tipo={desenho} folhas={inteiro(folhas)} larguraMm={primeira.larguraMm || 2000} alturaMm={primeira.alturaMm || 1200} />
          )}
        </div>
      </div>

      <DesenhoPersonalizado
        propostaId={propostaId}
        itemId={itemId}
        desenhoInicial={item?.desenho ?? null}
        automatico={<DesenhoEsquadria tipo={desenho} folhas={inteiro(folhas)} larguraMm={primeira.larguraMm || 2000} alturaMm={primeira.alturaMm || 1200} />}
        tamanho={tamanhoDesenho}
        aoMudarTamanho={setTamanhoDesenho}
        pendente={imagemPendente}
        aoEscolherPendente={setImagemPendente}
        avisoDeFalha={avisoDeDesenho}
        enviandoPendente={enviandoImagem}
        aoEnviado={imagemEnviada}
        aoOcupar={setOcupadoDoDesenho}
        aoMudar={mudarPrevia}
        herdado={herdado ? { url: herdado.url, tamanho: herdado.tamanho } : null}
      />

      {itemId && personalizado && !imagemPendente ? (
        <SalvarComoTipologia
          itemId={itemId}
          tipoDesenhoInicial={desenho as (typeof TIPOS_DESENHO)[number]}
          modeloInicial={tipologia?.templateDescricao ?? descricao}
          aoOcupar={setCriandoTipologia}
        />
      ) : null}

      <fieldset className="grid gap-2 rounded-lg border p-3">
        <legend className="px-1 text-sm font-medium">Medidas (mm) — vários vãos iguais no mesmo valor</legend>
        {medidas.map((m, i) => (
          <div key={m.chave} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_5rem_1fr_auto]">
            <Input inputMode="numeric" placeholder="Largura" value={m.largura} maxLength={5} aria-label={`Largura da medida ${i + 1}`} onChange={(e) => setMedidas((a) => a.map((x) => (x.chave === m.chave ? { ...x, largura: e.target.value } : x)))} />
            <Input inputMode="numeric" placeholder="Altura" value={m.altura} maxLength={5} aria-label={`Altura da medida ${i + 1}`} onChange={(e) => setMedidas((a) => a.map((x) => (x.chave === m.chave ? { ...x, altura: e.target.value } : x)))} />
            <Input inputMode="numeric" placeholder="Qtd" value={m.quantidade} maxLength={4} aria-label={`Quantidade da medida ${i + 1}`} onChange={(e) => setMedidas((a) => a.map((x) => (x.chave === m.chave ? { ...x, quantidade: e.target.value } : x)))} />
            <Input placeholder="Local (opcional)" value={m.local} maxLength={120} aria-label={`Local da medida ${i + 1}`} onChange={(e) => setMedidas((a) => a.map((x) => (x.chave === m.chave ? { ...x, local: e.target.value } : x)))} />
            <Button type="button" variant="ghost" size="sm" disabled={medidas.length === 1} aria-label={`Remover medida ${i + 1}`} onClick={() => setMedidas((a) => a.filter((x) => x.chave !== m.chave))}>
              <Trash2 aria-hidden />
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setMedidas((a) => [...a, { chave: novaChave(), largura: "", altura: "", quantidade: "1", local: "" }])}>
            <Plus aria-hidden /> Medida
          </Button>
          {medidasLidas.ok ? (
            <span className="text-muted-foreground text-xs">
              {medidasLidas.lidas.reduce((s, m) => s + m.quantidade, 0)} un · {areaM2(medidasLidas.lidas).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} m²
            </span>
          ) : null}
        </div>
      </fieldset>

      <label className="grid gap-1 text-sm">
        <span className="flex items-center justify-between gap-2">
          Descrição técnica {descricaoEditada ? "(editada à mão)" : tipologia ? "(gerada pelo modelo)" : ""}
          {descricaoEditada && gerada ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setDescricaoEditada(false)}>
              <RefreshCw aria-hidden /> Gerar de novo
            </Button>
          ) : null}
        </span>
        <AreaTexto value={descricaoAtual} rows={4} maxLength={1500} aria-label="Descrição técnica" onChange={(e) => { setDescricao(e.target.value); setDescricaoEditada(true); }} />
        {gerada && gerada.faltando.length > 0 && !descricaoEditada ? <span className="text-xs text-amber-700 dark:text-amber-400">Faltam no modelo: {gerada.faltando.map((f) => `{${f}}`).join(" ")}. Escolha acima ou edite o texto.</span> : null}
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          Local do item (opcional)
          <Input value={local} maxLength={120} onChange={(e) => setLocal(e.target.value)} aria-label="Local do item" />
        </label>
        <label className="grid gap-1 text-sm">
          Observações (opcional)
          <Input value={observacoes} maxLength={1000} onChange={(e) => setObservacoes(e.target.value)} aria-label="Observações do item" />
        </label>
        <label className="grid gap-1 text-sm">
          Opção
          <Selecao value={opcaoEscolhida} onChange={(e) => setOpcaoEscolhida(e.target.value)} aria-label="Opção do item">
            {opcoesDaProposta.map((o) => (
              <option key={o.id} value={o.id}>
                {o.nome}
              </option>
            ))}
          </Selecao>
        </label>
        <label className="grid gap-1 text-sm">
          Seção
          <Selecao value={grupoEscolhido} onChange={(e) => setGrupoEscolhido(e.target.value)} aria-label="Seção do item">
            <option value="">Sem seção</option>
            {grupos.map((g) => (
              <option key={g.id} value={g.id}>
                {g.nome}
              </option>
            ))}
          </Selecao>
        </label>
      </div>

      <fieldset className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Preço do item</legend>
        <label className="grid gap-1 text-sm">
          Como calcular
          <Selecao value={modo} onChange={(e) => setModo(e.target.value as typeof modo)} aria-label="Como calcular o preço">
            {MODOS_PRECO.map((m) => (
              <option key={m} value={m}>
                {ROTULO_MODO_PRECO[m]}
              </option>
            ))}
          </Selecao>
        </label>
        {modo === "MANUAL" || (previa && !previa.ok && modo === "TABELA") || errosCampo.valorManual ? (
          <label className="grid gap-1 text-sm">
            Valor do item (R$)
            <Input inputMode="numeric" placeholder="0,00" value={valorManual} maxLength={14} aria-label="Valor do item" onPaste={(e) => aoColarMoeda(e, setValorManual)} onChange={(e) => setValorManual(mascararMoeda(e.target.value))} aria-invalid={!!errosCampo.valorManual} />
            {errosCampo.valorManual ? <span role="alert" className="text-destructive text-xs">{errosCampo.valorManual}</span> : <span className="text-muted-foreground text-xs">Preço total do item (todas as medidas).</span>}
          </label>
        ) : null}
        {modo === "COMPOSICAO" && opcoes.config.verCusto ? (
          <label className="grid gap-1 text-sm">
            Markup deste item (%) — opcional
            <Input inputMode="decimal" value={markup} maxLength={8} placeholder="vazio = o da proposta ou da categoria" aria-label="Markup do item" onChange={(e) => setMarkup(e.target.value)} />
          </label>
        ) : null}
        <div className="sm:col-span-2" aria-live="polite">
          {previaVisivel ? (
            previaVisivel.ok ? (
              <p className="text-sm">
                Preço: <strong>{formatarMoeda(previaVisivel.preco)}</strong>
                {opcoes.config.verCusto && previaVisivel.custo !== null ? <span className="text-muted-foreground"> · custo estimado {formatarMoeda(previaVisivel.custo)}</span> : null}
                {opcoes.config.verCusto && previaVisivel.markupPb !== null ? <span className="text-muted-foreground"> · markup {pontosBaseParaPercentual(previaVisivel.markupPb)}%</span> : null}
                {previaVisivel.aviso ? <span className="block text-xs text-amber-700 dark:text-amber-400">{previaVisivel.aviso}</span> : null}
              </p>
            ) : (
              <p className="text-muted-foreground text-sm">{previaVisivel.erro}</p>
            )
          ) : (
            <p className="text-muted-foreground text-sm">{medidasLidas.ok ? "Calculando…" : "Informe as medidas para ver o preço."}</p>
          )}
        </div>
      </fieldset>

      {erro ? (
        <p role="alert" className="text-destructive text-sm">
          {erro}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={aoFechar} disabled={ocupado}>
          {itemId && !item ? "Fechar" : "Cancelar"}
        </Button>
        <Button type="button" onClick={salvar} disabled={ocupado}>
          {ocupado ? <Loader2 className="animate-spin" aria-hidden /> : null} {itemId ? "Salvar item" : "Adicionar item"}
        </Button>
      </DialogFooter>
    </div>
  );
}
