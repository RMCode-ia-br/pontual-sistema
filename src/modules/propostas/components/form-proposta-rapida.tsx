"use client";

import { Loader2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { CampoMascarado } from "@/components/campo-mascarado";
import { Campo, ariaDoCampo } from "@/components/formulario";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { camposDeEndereco } from "@/lib/dominio/proposta-rapida";
import { mascararTelefone } from "@/lib/formatadores/mascaras";

import { criarPropostaRapidaAcao, sugerirClientesParaPropostaRapida, verificarNomeNaPropostaRapida, type ClienteSugeridoNaTela } from "../actions/proposta-rapida";

type Props = { podeCriarCliente: boolean; podeVerClientes: boolean; podeGravarEndereco: boolean };

/** Campos que mostram o próprio erro: nesses casos a mensagem geral não repete o texto. */
const CAMPOS_DA_TELA = ["nome", "telefone", "endereco", "cidade", "produto"];
const ESTILO_GRANDE = "h-11 text-base";
const digitos = (t: string) => t.replace(/\D/g, "");

/**
 * Proposta rápida: uma tela só, SÓ o nome é obrigatório. Sugere clientes já cadastrados enquanto a pessoa digita (nome ou telefone);
 * escolher um cria só o projeto e a proposta. Sem telefone e sem escolha, pergunta UMA vez se o nome é de um cliente que já existe.
 * O botão fica travado durante o envio e o servidor ainda protege contra repetição (`envioId`).
 */
export function FormPropostaRapida({ podeCriarCliente, podeVerClientes, podeGravarEndereco }: Props) {
  const router = useRouter();
  const [envioId] = useState(() => crypto.randomUUID());
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [endereco, setEndereco] = useState("");
  const [cidade, setCidade] = useState("");
  const [produto, setProduto] = useState("");
  const [escolhido, setEscolhido] = useState<ClienteSugeridoNaTela | null>(null);
  const [sugestoes, setSugestoes] = useState<{ termo: string; lista: ClienteSugeridoNaTela[] } | null>(null);
  const [equivalentes, setEquivalentes] = useState<ClienteSugeridoNaTela[] | null>(null);
  const [criarNovoMesmoAssim, setCriarNovoMesmoAssim] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const trava = useRef(false);
  const perguntaRef = useRef<HTMLDivElement>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [campos, setCampos] = useState<Record<string, string>>({});

  // Sugestões: pelo telefone completo, ou pelo nome (a partir de 2 letras). O resultado guarda o termo que o gerou.
  const termo = escolhido || !podeVerClientes ? "" : digitos(telefone).length >= 10 ? digitos(telefone) : nome.trim().length >= 2 ? nome.trim() : "";
  useEffect(() => {
    if (!termo) return;
    let cancelado = false;
    const espera = setTimeout(async () => {
      const r = await sugerirClientesParaPropostaRapida(termo);
      if (!cancelado) setSugestoes({ termo, lista: r.ok && r.dados ? r.dados : [] });
    }, 250);
    return () => {
      cancelado = true;
      clearTimeout(espera);
    };
  }, [termo]);
  // A pergunta nasce abaixo dos campos: leva a tela até ela (no celular ficaria fora da vista) e dá foco para o leitor de tela.
  useEffect(() => {
    if (!equivalentes) return;
    perguntaRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    perguntaRef.current?.focus({ preventScroll: true });
  }, [equivalentes]);
  const lista = termo && sugestoes?.termo === termo ? sugestoes.lista : [];

  function escolher(c: ClienteSugeridoNaTela) {
    setEscolhido(c);
    setEquivalentes(null);
    setSugestoes(null);
  }

  async function enviar(sobrescrever?: { cliente?: ClienteSugeridoNaTela; novoMesmoAssim?: boolean }) {
    if (trava.current) return;
    trava.current = true;
    setEnviando(true);
    setErro(null);
    setCampos({});
    let navegando = false;
    try {
      const cliente = sobrescrever?.cliente ?? escolhido;
      const novoMesmoAssim = sobrescrever?.novoMesmoAssim ?? criarNovoMesmoAssim;
      // Pergunta única: sem telefone, sem cliente escolhido e ainda não respondida.
      if (!cliente && digitos(telefone) === "" && !novoMesmoAssim && podeVerClientes && nome.trim().length >= 2) {
        const r = await verificarNomeNaPropostaRapida(nome.trim());
        if (r.ok && r.dados && r.dados.length > 0) {
          setEquivalentes(r.dados);
          return;
        }
      }
      setEquivalentes(null);
      const fim = camposDeEndereco(!!cliente && !podeGravarEndereco, endereco, cidade);
      const r = await criarPropostaRapidaAcao({
        envioId,
        nome: cliente ? "" : nome,
        clienteId: cliente?.id ?? "",
        telefone: cliente ? "" : telefone,
        endereco: fim.endereco,
        cidade: fim.cidade,
        produto,
      });
      if (r.ok && r.dados) {
        toast.success(r.mensagem ?? "Proposta criada.");
        if (r.dados.clienteReaproveitado && !cliente) toast.info("Já havia cadastro com este telefone e este nome: usamos o cadastro existente.");
        if (r.dados.telefoneDeOutroNome) toast.info("Este telefone já era de outra pessoa: o cadastro ficou separado e a ficha do cliente avisa.");
        navegando = true; // segue travado até a navegação: nada de segundo clique
        router.push(`/propostas/${r.dados.id}`);
        return;
      }
      if (!r.ok) {
        setErro(r.erro);
        setCampos(r.campos ?? {});
      }
    } catch {
      setErro("Não foi possível criar a proposta agora. Tente de novo.");
    } finally {
      if (!navegando) {
        trava.current = false;
        setEnviando(false);
      }
    }
  }

  const semTelefone = !escolhido && nome.trim().length >= 2 && digitos(telefone) === "";
  const enderecoBloqueado = !!escolhido && !podeGravarEndereco;

  return (
    <form
      className="grid max-w-xl gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void enviar();
      }}
    >
      <Campo id="rapida-nome" rotulo="Nome do cliente" obrigatorio erro={campos.nome} dica={escolhido ? undefined : "Nome e sobrenome, como o cliente se apresentou."}>
        {escolhido ? (
          <div className="flex items-center gap-2">
            <Input id="rapida-nome" readOnly value={escolhido.nome} className={`${ESTILO_GRANDE} bg-muted flex-1`} />
            <Button type="button" variant="outline" size="icon" className="size-11" aria-label="Tirar o cliente escolhido" onClick={() => setEscolhido(null)}>
              <X aria-hidden />
            </Button>
          </div>
        ) : (
          <Input
            id="rapida-nome"
            value={nome}
            onChange={(e) => {
              setNome(e.target.value);
              setCriarNovoMesmoAssim(false);
              setEquivalentes(null);
            }}
            className={ESTILO_GRANDE}
            maxLength={120}
            autoComplete="off"
            autoFocus
            {...ariaDoCampo("rapida-nome", campos.nome)}
          />
        )}
      </Campo>

      {escolhido ? (
        <p className="text-muted-foreground -mt-3 text-sm" role="status">
          Cliente já cadastrado{escolhido.telefone ? ` (${escolhido.telefone})` : ""}. Será criado só um projeto novo e a proposta.
        </p>
      ) : (
        <>
          <Campo id="rapida-telefone" rotulo="Telefone (WhatsApp)" erro={campos.telefone} dica="Opcional. Com telefone o sistema evita cliente repetido.">
            <CampoMascarado
              id="rapida-telefone"
              mascara={mascararTelefone}
              type="tel"
              inputMode="tel"
              autoComplete="off"
              placeholder="(22) 99999-9999"
              className={ESTILO_GRANDE}
              value={telefone}
              onChange={(e) => setTelefone(e.target.value)}
              {...ariaDoCampo("rapida-telefone", campos.telefone)}
            />
          </Campo>
          {semTelefone ? (
            <p className="text-muted-foreground -mt-3 text-sm" role="status">
              Sem telefone não dá para evitar cliente repetido nem enviar a proposta pelo WhatsApp pelo sistema.
            </p>
          ) : null}
        </>
      )}

      {lista.length > 0 ? (
        <div className="rounded-lg border p-2" role="group" aria-label="Clientes já cadastrados que combinam" aria-live="polite">
          <p className="text-muted-foreground px-1 pb-1 text-xs">Já existe? Toque para usar o cadastro:</p>
          <ul className="grid gap-1">
            {lista.map((c) => (
              <li key={c.id}>
                <button type="button" className="hover:bg-muted flex min-h-11 w-full flex-col justify-center rounded-md px-2 text-left text-sm" onClick={() => escolher(c)}>
                  <span className="font-medium">{c.nome}</span>
                  <span className="text-muted-foreground text-xs">{[c.telefone, c.cidade].filter(Boolean).join(" · ") || "sem telefone nem obra cadastrados"}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <Campo id="rapida-endereco" rotulo="Endereço da obra" erro={campos.endereco} dica={enderecoBloqueado ? "Seu perfil não grava endereço em cliente já cadastrado: complete depois, na ficha." : "Opcional."}>
        <Input id="rapida-endereco" value={endereco} onChange={(e) => setEndereco(e.target.value)} className={ESTILO_GRANDE} maxLength={200} disabled={enderecoBloqueado} autoComplete="off" {...ariaDoCampo("rapida-endereco", campos.endereco)} />
      </Campo>
      <Campo id="rapida-cidade" rotulo="Cidade da obra" erro={campos.cidade} dica={enderecoBloqueado ? undefined : "Opcional."}>
        <Input id="rapida-cidade" value={cidade} onChange={(e) => setCidade(e.target.value)} className={ESTILO_GRANDE} maxLength={80} disabled={enderecoBloqueado} autoComplete="off" {...ariaDoCampo("rapida-cidade", campos.cidade)} />
      </Campo>
      <Campo id="rapida-produto" rotulo="Produto ou serviço" erro={campos.produto} dica="Opcional. Vira o nome do projeto (ex.: Box de banheiro).">
        <Input id="rapida-produto" value={produto} onChange={(e) => setProduto(e.target.value)} className={ESTILO_GRANDE} maxLength={120} autoComplete="off" {...ariaDoCampo("rapida-produto", campos.produto)} />
      </Campo>

      {!podeCriarCliente && !escolhido ? (
        <p className="text-muted-foreground text-sm" role="status">
          Seu perfil não cadastra cliente novo: escolha um cliente já cadastrado (digite o nome ou o telefone acima).
        </p>
      ) : null}

      {equivalentes ? (
        <div ref={perguntaRef} tabIndex={-1} role="alertdialog" aria-label="Já existe um cliente com esse nome" aria-describedby="rapida-pergunta-texto" className="grid gap-3 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          <p id="rapida-pergunta-texto">
            Já existe <strong>{equivalentes.map((c) => c.nome).join(", ")}</strong>. Usar este cliente ou criar um novo mesmo assim?
          </p>
          <div className="flex flex-wrap gap-2">
            {equivalentes.map((c) => (
              <Button key={c.id} type="button" className="h-11" disabled={enviando} onClick={() => { escolher(c); void enviar({ cliente: c }); }}>
                Usar {c.nome}
                {c.telefone || c.cidade ? ` (${[c.telefone, c.cidade].filter(Boolean).join(" · ")})` : ""}
              </Button>
            ))}
            <Button type="button" variant="outline" className="h-11" disabled={enviando || !podeCriarCliente} onClick={() => { setCriarNovoMesmoAssim(true); void enviar({ novoMesmoAssim: true }); }}>
              Criar um novo mesmo assim
            </Button>
          </div>
          {!podeCriarCliente ? <p className="text-muted-foreground text-xs">Seu perfil não cadastra cliente novo.</p> : null}
        </div>
      ) : null}

      {erro && !Object.keys(campos).some((k) => CAMPOS_DA_TELA.includes(k)) ? (
        <p role="alert" className="text-destructive text-sm">
          {erro}
        </p>
      ) : null}

      <div>
        <Button type="submit" className="h-11 px-6 text-base" disabled={enviando || (nome.trim().length < 2 && !escolhido)}>
          {enviando ? <Loader2 className="animate-spin" aria-hidden /> : null} Criar proposta
        </Button>
      </div>
    </form>
  );
}
