import { Font, Image, Line, Rect, Svg, Text, View } from "@react-pdf/renderer";

import { ALTURA_QUADRO, gerarDesenho, LARGURA_QUADRO, type TipoDesenho } from "@/lib/dominio/desenho";
import { FAMILIA_PDF, registrarFontesDoPdf } from "@/lib/pdf/fontes";
import { quebrasDaPalavra } from "@/lib/pdf/quebra-de-palavras";
import { COR_PADRAO_DO_SISTEMA, derivarTemaDaMarca } from "@/lib/tema/derivar";

import type { ImagemCarregada } from "./imagens";

export { FAMILIA_PDF };

// As propostas reais não hifenizam palavras ("TEM-PERADO"): a palavra fica inteira, salvo as longas demais para caber numa linha.
Font.registerHyphenationCallback((palavra) => quebrasDaPalavra(palavra));
// Geist, a mesma fonte da interface (os TTF vão junto no deploy; ver next.config.ts).
registrarFontesDoPdf();

/** Negrito dos títulos: Geist SemiBold (600), como os títulos do site. */
export const NEGRITO = { fontFamily: FAMILIA_PDF, fontWeight: 600 } as const;

/** Neutros do site da empresa (docs/IDENTIDADE_VISUAL.md), em vez dos cinzas genéricos de antes. */
export const COR_PDF = {
  texto: "#121921",
  textoForte: "#414853",
  suave: "#5e646c",
  linha: "#b9bec4",
  /** Borda dos quadros de forma de pagamento (cinza mais firme, com traço mais grosso; Fase 3.6c). */
  quadro: "#8a9099",
  borda: "#dee2e5",
  fundoSuave: "#e8ebef",
  /** Preenchimento do vidro nos desenhos esquemáticos (accent do site). */
  vidro: "#e5f0fc",
  alerta: "#e40014",
} as const;

/**
 * Cor da marca vinda de Configurações para o PDF (fundo branco): a variante do tema claro, que já tem
 * contraste AA sobre branco (cores claras como amarelo são escurecidas). Inválida ou vazia: azul padrão.
 */
export function corDaMarca(cor: string | null): string {
  return derivarTemaDaMarca(cor)?.claro["--primary"] ?? COR_PADRAO_DO_SISTEMA;
}

export function moeda(centavos: number): string {
  return (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function dataBr(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** Desenho esquemático da esquadria (mesmas formas da tela). */
export function DesenhoPdf({ tipo, folhas, larguraMm, alturaMm, largura = 96 }: { tipo: string; folhas: number | null; larguraMm: number; alturaMm: number; largura?: number }) {
  const formas = gerarDesenho({ tipo: tipo as TipoDesenho, folhas, larguraMm, alturaMm });
  const altura = (largura * ALTURA_QUADRO) / LARGURA_QUADRO;
  return (
    <Svg width={largura} height={altura} viewBox={`0 0 ${LARGURA_QUADRO} ${ALTURA_QUADRO}`}>
      {formas.map((f, i) =>
        f.t === "rect" ? (
          // A primeira forma é a moldura (perfil de alumínio): traço grosso, como nos desenhos das propostas reais.
          <Rect key={i} x={f.x} y={f.y} width={f.w} height={f.h} fill={f.vidro ? COR_PDF.vidro : "none"} stroke={COR_PDF.texto} strokeWidth={i === 0 ? 2.6 : 0.9} />
        ) : (
          <Line key={i} x1={f.x1} y1={f.y1} x2={f.x2} y2={f.y2} stroke={COR_PDF.texto} strokeWidth={0.7} strokeDasharray={f.tracejada ? "2 1.6" : undefined} />
        ),
      )}
    </Svg>
  );
}

/**
 * Desenho personalizado (imagem do usuário) na caixa do desenho: centralizado, proporção preservada (sem esticar nem
 * cortar), fundo branco. A imagem já vem processada (até 1600 px, sem metadados).
 */
export function ImagemDoDesenhoPdf({ imagem, largura, altura }: { imagem: ImagemCarregada; largura: number; altura: number }) {
  return (
    <View style={{ width: largura, height: altura, backgroundColor: "#ffffff", justifyContent: "center", alignItems: "center" }}>
      {/* eslint-disable-next-line jsx-a11y/alt-text -- Image do react-pdf (PDF), não é <img> HTML */}
      <Image src={imagem} style={{ width: largura, height: altura, objectFit: "contain" }} />
    </View>
  );
}

/** Título em caixa cinza centralizada ("ESCOPO DO SERVIÇO", "NOTAS IMPORTANTES", "TERMOS COMERCIAIS"), como nas propostas reais. */
export function CaixaTitulo({ texto }: { texto: string }) {
  return (
    <View style={{ backgroundColor: COR_PDF.fundoSuave, borderWidth: 1, borderColor: COR_PDF.texto, paddingVertical: 5, marginBottom: 8 }}>
      <Text style={{ fontSize: 9.5, ...NEGRITO, textAlign: "center" }}>{texto}</Text>
    </View>
  );
}

/** Rodapé fixo em TODAS as páginas: endereço, CNPJ, telefone, e-mail e numeração. */
export function Rodape({ itens, cor }: { itens: string[]; cor: string }) {
  return (
    <View fixed style={{ position: "absolute", left: 36, right: 36, bottom: 18, borderTopWidth: 1, borderTopColor: cor, paddingTop: 4 }}>
      {/* Um Text por item (rótulo e valor juntos): a linha só quebra ENTRE itens; o travessão fica colado ao fim do item. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center" }}>
        {itens.map((item, i) => (
          <Text key={i} style={{ fontSize: 7, color: COR_PDF.textoForte, marginHorizontal: 2 }}>
            {i < itens.length - 1 ? `${item} —` : item}
          </Text>
        ))}
      </View>
      <Text style={{ fontSize: 7, color: COR_PDF.suave, textAlign: "center", marginTop: 1 }} render={({ pageNumber, totalPages }) => `Página ${pageNumber} de ${totalPages}`} />
    </View>
  );
}
