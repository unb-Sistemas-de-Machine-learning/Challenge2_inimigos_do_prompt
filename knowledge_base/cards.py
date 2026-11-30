"""Validação dos cartões de conhecimento contra o texto das fontes oficiais e geração do módulo TypeScript do frontend.

Um cartão liga um tipo de desvio postural a uma recomendação curta, separando:
- Cartões `tipo_fonte: oficial` (padrão): exigem `fonte_id`, `versao_fonte` e `trecho` literal
  verificado no PDF (`knowledge_base/raw/`) ou no corpus versionado (`knowledge_base/corpus/chunks.jsonl`).
- Cartões `tipo_fonte: heuristica`: representam regras operacionais do ErgoAI sem citação normativa
  direta (`fonte_id: null`, `trecho: null` e `aviso_heuristica` obrigatório — proibido atribuir fonte oficial falsa).

Uso (a partir da raiz do repositório):
  uv run --project backend python -m knowledge_base.cards
  uv run --project backend python -m knowledge_base.cards --source corpus
  uv run --project backend python -m knowledge_base.cards --source corpus --export-frontend
"""
import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

import yaml

from .clean import clean_text, remove_repeated_lines
from .ingest import (
    DEFAULT_CORPUS_CHUNKS,
    DEFAULT_RAW_DIR,
    DEFAULT_SOURCES,
    KB_DIR,
    REPO_ROOT,
    carregar_chunks_jsonl,
    extrair_paginas,
)

DEFAULT_CARDS_DIR = KB_DIR / "cards"
DEFAULT_FRONTEND_CARDS_OUT = REPO_ROOT / "frontend" / "src" / "data" / "knowledgeCards.ts"

CAMPOS_COMUNS = ["id", "tipo_desvio", "texto_curto", "versao_cartao", "status"]
CAMPOS_OFICIAIS = ["fonte_id", "versao_fonte", "trecho"]
TIPOS_FONTE_VALIDOS = {"oficial", "heuristica"}
STATUS_VALIDOS = {"rascunho", "aprovado"}
MAX_TRECHO = 400   # trechos curtos: citação com atribuição, sem reproduzir o documento
MAX_TEXTO_CURTO = 280

CLINICAL_DISCLAIMER = (
    "Aviso de Escopo (RF20 / RN07): O ErgoAI realiza estimativas geométricas educativas por câmera "
    "frontal e não realiza diagnósticos médicos ou fisioterapêuticos. Em caso de dor persistente, "
    "procure um profissional de saúde."
)

_TRADUCAO = str.maketrans({"\u201c": '"', "\u201d": '"', "\u2018": "'", "\u2019": "'",
                           "\u2013": "-", "\u2014": "-"})


def normalizar(texto):
    """Normaliza para comparação: Unicode (inclui ligaturas), aspas/travessões, espaços e caixa."""
    t = unicodedata.normalize("NFKC", str(texto)).replace("\u00ad", "").translate(_TRADUCAO)
    return re.sub(r"\s+", " ", t).strip().lower()


def carregar_paginas_normalizadas(fonte, raw_dir):
    """Reaproveita a mesma extração e limpeza do pipeline de ingestão. Retorna None se o arquivo não existir."""
    caminho = Path(raw_dir) / fonte["arquivo_local"]
    if not caminho.exists():
        return None
    paginas = remove_repeated_lines(extrair_paginas(caminho))
    return [normalizar(clean_text(p)) for p in paginas]


def _reconstruir_pagina_de_chunks(textos_ordenados):
    """Junta chunks da mesma página removendo sobreposição de linhas entre chunks consecutivos."""
    linhas_acum = []
    for texto in textos_ordenados:
        linhas = [l for l in str(texto).splitlines() if l.strip()]
        sobreposicao = 0
        max_ov = min(len(linhas_acum), len(linhas))
        for k in range(max_ov, 0, -1):
            if linhas_acum[-k:] == linhas[:k]:
                sobreposicao = k
                break
        linhas_acum.extend(linhas[sobreposicao:])
    return "\n".join(linhas_acum)


def carregar_paginas_do_corpus(corpus_path):
    """Carrega páginas normalizadas por `document_id` a partir de `chunks.jsonl`.

    Retorna `{document_id: [texto_normalizado_pag_1, texto_normalizado_pag_2, ...]}`.
    """
    registros = carregar_chunks_jsonl(corpus_path)
    agrupado = {}
    for reg in registros:
        meta = reg.get("metadata", {})
        doc_id = meta.get("document_id")
        pagina = meta.get("page")
        if not doc_id or not isinstance(pagina, int) or pagina < 1:
            continue
        chunk_idx = int(meta.get("chunk", 0))
        agrupado.setdefault(doc_id, {}).setdefault(pagina, []).append((chunk_idx, reg.get("text", "")))

    paginas_por_fonte = {}
    for doc_id, por_pagina in agrupado.items():
        max_pag = max(por_pagina.keys())
        paginas = [""] * max_pag
        for num_pag, itens in por_pagina.items():
            ordenados = [txt for _, txt in sorted(itens, key=lambda x: x[0])]
            paginas[num_pag - 1] = normalizar(_reconstruir_pagina_de_chunks(ordenados))
        paginas_por_fonte[doc_id] = paginas
    return paginas_por_fonte


def carregar_fontes_texto(fontes_por_id, raw_dir, corpus_path, source_mode="auto"):
    """Carrega `{fonte_id: [paginas_normalizadas] | None}` conforme o modo (`pdf`, `corpus` ou `auto`)."""
    if source_mode == "pdf":
        return {fid: carregar_paginas_normalizadas(f, raw_dir) for fid, f in fontes_por_id.items()}

    corpus_paginas = None
    cpath = Path(corpus_path)
    if source_mode == "corpus":
        if cpath.exists():
            corpus_paginas = carregar_paginas_do_corpus(cpath)
        else:
            corpus_paginas = {}
        return {fid: corpus_paginas.get(fid) for fid in fontes_por_id}

    resultado = {}
    for fid, f in fontes_por_id.items():
        pags = carregar_paginas_normalizadas(f, raw_dir)
        if pags is None and cpath.exists():
            if corpus_paginas is None:
                corpus_paginas = carregar_paginas_do_corpus(cpath)
            pags = corpus_paginas.get(fid)
        resultado[fid] = pags
    return resultado


def validar_cartao(card, fontes_por_id, paginas_por_fonte, tipos_validos, *, estrito=False):
    """Retorna (erros, avisos) de um cartão. paginas_por_fonte: {fonte_id: [texto_normalizado_por_pagina] | None}."""
    erros, avisos = [], []

    tipo_fonte = card.get("tipo_fonte") or "oficial"
    if tipo_fonte not in TIPOS_FONTE_VALIDOS:
        return [f"tipo_fonte inválido '{tipo_fonte}' (use: {', '.join(sorted(TIPOS_FONTE_VALIDOS))})"], avisos

    obrigatorios = list(CAMPOS_COMUNS)
    if tipo_fonte == "oficial":
        obrigatorios.extend(CAMPOS_OFICIAIS)

    faltando = [c for c in obrigatorios if card.get(c) in (None, "")]
    if faltando:
        return [f"campos obrigatórios ausentes: {', '.join(faltando)}"], avisos
    if card["status"] not in STATUS_VALIDOS:
        erros.append(f"status inválido '{card['status']}' (use: {', '.join(sorted(STATUS_VALIDOS))})")
    if tipos_validos and card["tipo_desvio"] not in tipos_validos:
        erros.append(f"tipo_desvio '{card['tipo_desvio']}' não está em cards/_tipos_desvio.yaml")
    if len(str(card["texto_curto"])) > MAX_TEXTO_CURTO:
        erros.append(f"texto_curto com mais de {MAX_TEXTO_CURTO} caracteres")

    # Cartão heurístico: proibido atribuir fonte oficial ou trecho falso; exige aviso explícito.
    if tipo_fonte == "heuristica":
        if card.get("fonte_id") not in (None, ""):
            erros.append("cartão 'heuristica' não pode atribuir fonte_id oficial (use null)")
        if card.get("trecho") not in (None, ""):
            erros.append("cartão 'heuristica' não pode preencher trecho normativo (use null)")
        if card.get("aviso_heuristica") in (None, ""):
            erros.append("cartão 'heuristica' exige campo 'aviso_heuristica' explicando que não há citação normativa")
        return erros, avisos

    if len(str(card["trecho"])) > MAX_TRECHO:
        erros.append(f"trecho com mais de {MAX_TRECHO} caracteres (use uma citação curta)")

    # Problemas de conteúdo: sempre erro se estrito=True ou status=="aprovado"; aviso caso contrário.
    destino = erros if (estrito or card["status"] == "aprovado") else avisos
    fonte = fontes_por_id.get(card["fonte_id"])
    if fonte is None:
        erros.append(f"fonte_id '{card['fonte_id']}' não existe em sources.yaml")
        return erros, avisos
    if str(card["versao_fonte"]) != str(fonte.get("versao", "")):
        destino.append("versao_fonte difere do campo 'versao' em sources.yaml")
    paginas = paginas_por_fonte.get(card["fonte_id"])
    if paginas is None:
        destino.append(f"fonte '{card['fonte_id']}' ausente em raw/corpus (não foi possível conferir o trecho)")
        return erros, avisos

    alvo = normalizar(card["trecho"])
    pagina = card.get("pagina")
    if pagina not in (None, ""):
        if not isinstance(pagina, int) or not 1 <= pagina <= len(paginas):
            destino.append(f"pagina {pagina} fora do intervalo 1..{len(paginas)}")
        elif alvo not in paginas[pagina - 1]:
            destino.append(f"trecho não encontrado na página {pagina}")
    elif not any(alvo in p for p in paginas):
        destino.append("trecho não encontrado no documento (precisa estar inteiro em uma única página)")
    return erros, avisos


def carregar_cartoes(cards_dir):
    cartoes = []
    for arq in sorted(Path(cards_dir).glob("*.yaml")):
        if arq.name.startswith("_"):
            continue
        dados = yaml.safe_load(arq.read_text(encoding="utf-8"))
        cartoes.append((arq.name, dados if isinstance(dados, dict) else {}))
    return cartoes


def _formatar_referencia_fonte(card, fontes_por_id):
    if (card.get("tipo_fonte") or "oficial") == "heuristica":
        return None
    fonte = fontes_por_id.get(card["fonte_id"], {})
    titulo = str(fonte.get("titulo") or card["fonte_id"])
    source = str(fonte.get("source") or "")
    versao = str(card.get("versao_fonte") or fonte.get("versao") or "")
    partes = [titulo]
    if source:
        partes.append(source)
    if versao:
        partes.append(versao)
    ref = " — ".join(partes)
    detalhes = []
    if card.get("secao"):
        detalhes.append(str(card["secao"]))
    if card.get("pagina") not in (None, ""):
        detalhes.append(f"p. {card['pagina']}")
    if detalhes:
        ref = f"{ref} ({', '.join(detalhes)})"
    return ref


def _ts_val(val):
    if val is None:
        return "null"
    return json.dumps(val, ensure_ascii=False)


def gerar_typescript_cartoes(cards_dir=DEFAULT_CARDS_DIR, sources_path=DEFAULT_SOURCES):
    """Gera de forma determinística o conteúdo de `frontend/src/data/knowledgeCards.ts` a partir dos YAML."""
    fontes = yaml.safe_load(Path(sources_path).read_text(encoding="utf-8"))["fontes"]
    fontes_por_id = {f["id"]: f for f in fontes}

    tipos_arq = Path(cards_dir) / "_tipos_desvio.yaml"
    ordem_tipos = yaml.safe_load(tipos_arq.read_text(encoding="utf-8")).get("tipos", [])

    por_tipo = {}
    for _, card in carregar_cartoes(cards_dir):
        tipo = card.get("tipo_desvio")
        if tipo:
            por_tipo[tipo] = card

    faltando = [t for t in ordem_tipos if t not in por_tipo]
    if faltando:
        raise ValueError(f"Tipos de desvio sem cartão YAML correspondente: {', '.join(faltando)}")

    linhas = [
        "/* eslint-disable */",
        "/**",
        " * ARQUIVO GERADO AUTOMATICAMENTE — NÃO EDITE MANUALMENTE.",
        " * Fonte da verdade: knowledge_base/cards/*.yaml + knowledge_base/sources.yaml",
        " * Para regerar: uv run --project backend python -m knowledge_base.cards --source corpus --export-frontend",
        " */",
        "",
        "import type { DeviationType, KnowledgeCard, KnowledgeCardType } from '../types/contracts';",
        "",
        "export type { DeviationType, KnowledgeCard, KnowledgeCardType };",
        "",
        "export const KNOWLEDGE_CARDS: Record<KnowledgeCardType, KnowledgeCard> = {",
    ]

    for tipo in ordem_tipos:
        c = por_tipo[tipo]
        tipo_fonte = c.get("tipo_fonte") or "oficial"
        ref_fonte = _formatar_referencia_fonte(c, fontes_por_id)
        trecho = None if tipo_fonte == "heuristica" else str(c["trecho"])
        fonte_id = None if tipo_fonte == "heuristica" else str(c["fonte_id"])
        versao_fonte = None if tipo_fonte == "heuristica" else str(c["versao_fonte"])
        secao = None if tipo_fonte == "heuristica" else (str(c["secao"]) if c.get("secao") else None)
        pagina = None if tipo_fonte == "heuristica" else (int(c["pagina"]) if c.get("pagina") not in (None, "") else None)
        aviso_heuristica = str(c["aviso_heuristica"]) if c.get("aviso_heuristica") else None

        linhas.extend([
            f"  {tipo}: {{",
            f"    id: {_ts_val(str(c['id']))},",
            f"    tipo: {_ts_val(tipo)},",
            f"    titulo: {_ts_val(str(c.get('titulo') or tipo))},",
            f"    severidadeLabel: {_ts_val(str(c.get('categoria') or ''))},",
            f"    orientacaoCurta: {_ts_val(str(c['texto_curto']))},",
            f"    acaoRecomendada: {_ts_val(str(c.get('acao_recomendada') or c['texto_curto']))},",
            f"    tipoFonte: {_ts_val(tipo_fonte)},",
            f"    fonte: {_ts_val(ref_fonte)},",
            f"    fonteId: {_ts_val(fonte_id)},",
            f"    versaoFonte: {_ts_val(versao_fonte)},",
            f"    secao: {_ts_val(secao)},",
            f"    pagina: {_ts_val(pagina)},",
            f"    trechoEvidencia: {_ts_val(trecho)},",
            f"    avisoHeuristica: {_ts_val(aviso_heuristica)},",
            f"    versaoCartao: {_ts_val(str(c['versao_cartao']))},",
            f"    status: {_ts_val(str(c['status']))},",
            "  },",
        ])

    linhas.extend([
        "};",
        "",
        f"export const CLINICAL_DISCLAIMER = {_ts_val(CLINICAL_DISCLAIMER)};",
        "",
    ])
    return "\n".join(linhas)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cards-dir", default=str(DEFAULT_CARDS_DIR))
    ap.add_argument("--sources", default=str(DEFAULT_SOURCES))
    ap.add_argument("--raw-dir", default=str(DEFAULT_RAW_DIR))
    ap.add_argument("--corpus", default=str(DEFAULT_CORPUS_CHUNKS), help="caminho do chunks.jsonl versionado")
    ap.add_argument(
        "--source",
        choices=("auto", "pdf", "corpus"),
        default="auto",
        help="origem do texto de referência: auto (PDF com fallback para corpus), pdf ou corpus",
    )
    ap.add_argument(
        "--strict",
        action="store_true",
        help="trata problemas de conteúdo como ERRO mesmo em cartões 'rascunho' (ativo por padrão em --source corpus)",
    )
    ap.add_argument(
        "--export-frontend",
        nargs="?",
        const=str(DEFAULT_FRONTEND_CARDS_OUT),
        default=None,
        help="gera frontend/src/data/knowledgeCards.ts a partir dos YAML validados (só grava se 0 erros)",
    )
    a = ap.parse_args(argv)

    fontes = yaml.safe_load(Path(a.sources).read_text(encoding="utf-8"))["fontes"]
    fontes_por_id = {f["id"]: f for f in fontes}
    tipos_arq = Path(a.cards_dir) / "_tipos_desvio.yaml"
    tipos = set(yaml.safe_load(tipos_arq.read_text(encoding="utf-8")).get("tipos", [])) if tipos_arq.exists() else set()
    paginas = carregar_fontes_texto(fontes_por_id, a.raw_dir, a.corpus, source_mode=a.source)
    estrito = a.strict or (a.source == "corpus")

    total_erros, ids_vistos = 0, {}
    cartoes = carregar_cartoes(a.cards_dir)
    for nome, card in cartoes:
        erros, avisos = validar_cartao(card, fontes_por_id, paginas, tipos, estrito=estrito)
        cid = card.get("id")
        if cid:
            if cid in ids_vistos:
                erros.append(f"id duplicado (também em {ids_vistos[cid]})")
            ids_vistos.setdefault(cid, nome)
        status = "ERRO" if erros else ("AVISO" if avisos else "OK")
        print(f"[{status}] {nome}")
        for m in erros:
            print(f"    erro: {m}")
        for m in avisos:
            print(f"    aviso: {m}")
        total_erros += len(erros)
    print(f"{len(cartoes)} cartão(ões) verificado(s) via {a.source}, {total_erros} erro(s).")
    if total_erros:
        return 1

    if a.export_frontend:
        conteudo = gerar_typescript_cartoes(a.cards_dir, a.sources)
        out_path = Path(a.export_frontend)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(conteudo, encoding="utf-8")
        print(f"[EXPORTADO] {out_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
