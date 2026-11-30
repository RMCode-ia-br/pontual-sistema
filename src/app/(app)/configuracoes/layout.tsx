import { SubmenuConfiguracoes } from "@/components/layout/submenu-configuracoes";
import { exigirSessao } from "@/lib/auth/sessao";
import { can, permissoesDe } from "@/lib/permissoes";

export default async function LayoutConfiguracoes({ children }: { children: React.ReactNode }) {
  const sessao = await exigirSessao();
  const { modulos, verValores, verCustoMargem } = permissoesDe(sessao);
  return (
    <div>
      <SubmenuConfiguracoes permissoes={{ modulos, verValores, verCustoMargem }} ehDono={can(sessao, "ver", "chave_api")} />
      {children}
    </div>
  );
}
