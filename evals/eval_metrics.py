"""Avaliação quantitativa (RNF07 / SPEC.md §13.1 e §13.2).

Executa duas frentes de avaliação sem depender de mídia pessoal nem de LLM:
- Parte A (postura): executa o motor TS real (frontend/src/posture-engine/postureEngine.ts)
  via Node.js sobre um conjunto rotulado de landmarks numéricos e calcula Precision, Recall, F1 e FPR.
- Parte B (rag): consulta o índice ChromaDB com perguntas rotuladas (incluindo detecção
  de vazamento dos Anexos I e II da NR-17) e valida cobertura de cartões em knowledge_base/cards/*.yaml.

Uso (a partir da raiz do repositório):
  uv run --project backend python -m evals.eval_metrics --parte postura
  uv run --project backend --extra rag python -m evals.eval_metrics --parte rag -k 3
  uv run --project backend --extra rag python -m evals.eval_metrics --parte tudo -k 3 [--out relatorio.json]
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

import yaml

from knowledge_base.cards import DEFAULT_CARDS_DIR, carregar_cartoes
from knowledge_base.embed import get_embedder
from knowledge_base.ingest import (
    COLECAO,
    DEFAULT_CORPUS_CHUNKS,
    DEFAULT_INDEX_DIR,
    DEFAULT_MANIFEST,
    inferir_escopo,
)

EVALS_DIR = Path(__file__).resolve().parent
DEFAULT_POSTURA_DATASET = EVALS_DIR / "datasets" / "postura_cenarios.json"
DEFAULT_RAG_DATASET = EVALS_DIR / "datasets" / "rag_perguntas.yaml"
DEFAULT_RUNNER = EVALS_DIR / "run_posture_engine.mjs"

MODOS_RAG = ("vector", "vector_filtered", "bm25_filtered", "hybrid_filtered")
CLASSES_POSTURA = (
    "FORWARD_HEAD",
    "TOO_CLOSE",
    "SHOULDER_TILT",
    "HEAD_TILT",
    "ELEVATED_SHOULDERS",
    "TRUNK_ROTATION",
)


def calcular_metricas_binarias(tp, fp, fn, tn):
    """Calcula Precision, Recall, F1-score e False Positive Rate (FPR) com proteção contra zero."""
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0
    fpr = fp / (fp + tn) if (fp + tn) > 0 else 0.0
    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "tn": tn,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "fpr": round(fpr, 4),
    }


def agregar_metricas_postura(resultados, classes=CLASSES_POSTURA):
    """Agrega matriz de confusão e métricas por classe, macro, micro e binária (alerta vs. sem desvio)."""
    por_classe = {}
    tot_tp = tot_fp = tot_fn = tot_tn = 0

    for cls in classes:
        tp = fp = fn = tn = 0
        for r in resultados:
            esperado_pos = r["rotulo_esperado"] == cls
            predito_pos = cls in r["alerts_triggered"]
            if esperado_pos and predito_pos:
                tp += 1
            elif not esperado_pos and predito_pos:
                fp += 1
            elif esperado_pos and not predito_pos:
                fn += 1
            else:
                tn += 1
        metricas_cls = calcular_metricas_binarias(tp, fp, fn, tn)
        metricas_cls["n"] = tp + fn
        por_classe[cls] = metricas_cls
        tot_tp += tp
        tot_fp += fp
        tot_fn += fn
        tot_tn += tn

    classes_sem_suporte = [c for c in classes if por_classe[c]["n"] == 0]
    classes_avaliadas_macro = [c for c in classes if por_classe[c]["n"] > 0 or por_classe[c]["fp"] > 0]
    n_macro = len(classes_avaliadas_macro)
    macro = {
        m: round(sum(por_classe[c][m] for c in classes_avaliadas_macro) / n_macro, 4) if n_macro else 0.0
        for m in ("precision", "recall", "f1", "fpr")
    }
    micro = calcular_metricas_binarias(tot_tp, tot_fp, tot_fn, tot_tn)
    n_total_positivos = sum(por_classe[c]["n"] for c in classes)
    n_total_negativos = len(resultados) - n_total_positivos

    bin_tp = bin_fp = bin_fn = bin_tn = 0
    falsos_positivos_detalhes = []
    falsos_negativos_detalhes = []
    for r in resultados:
        esperado_desvio = r["rotulo_esperado"] in classes
        emitiu_alerta = len(r["alerts_triggered"]) > 0
        if esperado_desvio and emitiu_alerta:
            bin_tp += 1
        elif not esperado_desvio and emitiu_alerta:
            bin_fp += 1
            falsos_positivos_detalhes.append({"id": r["id"], "esperado": r["rotulo_esperado"], "alertas": r["alerts_triggered"]})
        elif esperado_desvio and not emitiu_alerta:
            bin_fn += 1
            falsos_negativos_detalhes.append({"id": r["id"], "esperado": r["rotulo_esperado"], "max_values": r.get("max_values", {})})
        else:
            bin_tn += 1

    total_frames = sum(r.get("total_frames", 0) for r in resultados)
    low_conf_frames = sum(r.get("low_confidence_frames", 0) for r in resultados)
    latencias = [r.get("elapsed_ms", 0.0) for r in resultados]

    return {
        "total_cenarios": len(resultados),
        "n_total_positivos": n_total_positivos,
        "n_total_negativos": n_total_negativos,
        "por_classe": por_classe,
        "classes_avaliadas_macro": classes_avaliadas_macro,
        "classes_sem_suporte": classes_sem_suporte,
        "macro": macro,
        "micro": micro,
        "binario_alerta": calcular_metricas_binarias(bin_tp, bin_fp, bin_fn, bin_tn),
        "taxa_frames_baixa_confianca": round(low_conf_frames / total_frames, 4) if total_frames else 0.0,
        "latencia_media_cenario_ms": round(sum(latencias) / len(latencias), 3) if latencias else 0.0,
        "falsos_positivos": falsos_positivos_detalhes,
        "falsos_negativos": falsos_negativos_detalhes,
    }


def avaliar_postura(dataset_path=DEFAULT_POSTURA_DATASET, runner_path=DEFAULT_RUNNER):
    """Executa o detector TS real via Node.js e retorna relatório estruturado."""
    dataset_path = Path(dataset_path).resolve()
    runner_path = Path(runner_path).resolve()

    proc = subprocess.run(
        ["node", str(runner_path), str(dataset_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Falha ao executar motor postural via Node.js:\n{proc.stderr or proc.stdout}")

    bruto = json.loads(proc.stdout)
    metricas = agregar_metricas_postura(bruto["resultados"], tuple(bruto["classes_avaliadas"]))
    return {
        "aviso_escopo": (
            "BASELINE SINTETICO CONTROLADO DE REGRESSAO DO MOTOR (landmarks numericos sem midia; "
            "nao substitui a coleta real com voluntarios prevista em SPEC.md §13.1 e "
            "docs/protocolo-coleta-landmarks.md)."
        ),
        "engine_version": bruto["engine_version"],
        "engine_path": bruto["engine_path"],
        "dataset_tipo": bruto["dataset_tipo"],
        "dataset_versao": bruto["dataset_versao"],
        "metricas": metricas,
        "cenarios": bruto["resultados"],
    }


def _chunk_relevante(meta, pergunta):
    doc_id = meta.get("document_id", meta.get("fonte_id", ""))
    secao = meta.get("section", "unspecified")
    secoes_esperadas = pergunta.get("secoes_esperadas") or []
    secoes_proibidas = set(pergunta.get("secoes_proibidas") or [])
    if secao in secoes_proibidas:
        return False
    if doc_id != pergunta["document_id_esperado"]:
        return False
    if secoes_esperadas:
        return secao in secoes_esperadas
    return True


def avaliar_resultados_rag(perguntas, recuperados_por_id, k, cartoes_por_tipo=None, tipos_oficiais=None):
    """Calcula métricas de recuperação (Precision@k, Recall@k/Hit Rate, F1@k, MRR e FPR de vazamento)."""
    detalhes = []
    soma_prec = 0.0
    soma_hit = 0.0
    soma_mrr = 0.0

    chunks_avaliados_com_proibicao = 0
    chunks_vazamento = 0
    consultas_com_proibicao = 0
    consultas_com_vazamento = 0

    for p in perguntas:
        metas = (recuperados_por_id.get(p["id"]) or [])[:k]
        secoes_proibidas = set(p.get("secoes_proibidas") or [])
        relevantes = [_chunk_relevante(m, p) for m in metas]
        vazamentos = [m.get("section", "unspecified") in secoes_proibidas for m in metas]

        n_ret = len(metas)
        prec_k = sum(relevantes) / n_ret if n_ret > 0 else 0.0
        hit_k = 1.0 if any(relevantes) else 0.0
        mrr = 0.0
        for rank, eh_rel in enumerate(relevantes, start=1):
            if eh_rel:
                mrr = 1.0 / rank
                break

        soma_prec += prec_k
        soma_hit += hit_k
        soma_mrr += mrr

        if secoes_proibidas:
            consultas_com_proibicao += 1
            chunks_avaliados_com_proibicao += n_ret
            chunks_vazamento += sum(vazamentos)
            if any(vazamentos):
                consultas_com_vazamento += 1

        detalhes.append({
            "id": p["id"],
            "pergunta": p["pergunta"],
            "document_id_esperado": p["document_id_esperado"],
            "hit_at_k": int(hit_k),
            "precision_at_k": round(prec_k, 4),
            "mrr": round(mrr, 4),
            "vazamento_secao_proibida": any(vazamentos),
            "recuperados": [
                {
                    "document_id": m.get("document_id", ""),
                    "section": m.get("section", "unspecified"),
                    "page": m.get("page", None),
                    "relevante": rel,
                    "secao_proibida": vaz,
                }
                for m, rel, vaz in zip(metas, relevantes, vazamentos)
            ],
        })

    n_perg = len(perguntas)
    precision_at_k = soma_prec / n_perg if n_perg else 0.0
    hit_rate_at_k = soma_hit / n_perg if n_perg else 0.0
    f1_at_k = (
        2 * precision_at_k * hit_rate_at_k / (precision_at_k + hit_rate_at_k)
        if (precision_at_k + hit_rate_at_k) > 0
        else 0.0
    )
    mrr_medio = soma_mrr / n_perg if n_perg else 0.0
    fpr_vazamento_chunks = (
        chunks_vazamento / chunks_avaliados_com_proibicao if chunks_avaliados_com_proibicao else 0.0
    )
    fpr_vazamento_consultas = (
        consultas_com_vazamento / consultas_com_proibicao if consultas_com_proibicao else 0.0
    )

    cobertura_cartoes = None
    if cartoes_por_tipo is not None:
        tipos = sorted(tipos_oficiais or cartoes_por_tipo.keys())
        mapeados = [t for t in tipos if t in cartoes_por_tipo]
        faltando = [t for t in tipos if t not in cartoes_por_tipo]
        erros_cartao = []
        for p in perguntas:
            cid_esp = p.get("cartao_esperado")
            tipo = p.get("tipo_desvio")
            if cid_esp and tipo:
                encontrado = cartoes_por_tipo.get(tipo)
                if not encontrado or encontrado.get("id") != cid_esp:
                    erros_cartao.append({"pergunta_id": p["id"], "tipo_desvio": tipo, "esperado": cid_esp})
        cobertura_cartoes = {
            "tipos_oficiais": len(tipos),
            "tipos_com_cartao": len(mapeados),
            "tipos_faltando": faltando,
            "status_por_tipo": {t: cartoes_por_tipo[t].get("status", "?") for t in mapeados},
            "divergencias_mapeamento": erros_cartao,
        }

    return {
        "k": k,
        "total_perguntas": n_perg,
        "precision_at_k": round(precision_at_k, 4),
        "recall_at_k_hit_rate": round(hit_rate_at_k, 4),
        "f1_at_k": round(f1_at_k, 4),
        "hit_rate_at_k": round(hit_rate_at_k, 4),
        "mrr": round(mrr_medio, 4),
        "fpr_vazamento_secao_proibida_chunks": round(fpr_vazamento_chunks, 4),
        "fpr_vazamento_secao_proibida_consultas": round(fpr_vazamento_consultas, 4),
        "chunks_vazamento": chunks_vazamento,
        "chunks_avaliados_com_proibicao": chunks_avaliados_com_proibicao,
        "consultas_com_vazamento": consultas_com_vazamento,
        "consultas_com_proibicao": consultas_com_proibicao,
        "cobertura_cartoes": cobertura_cartoes,
        "detalhes": detalhes,
    }


def avaliar_rag(
    rag_dataset_path=DEFAULT_RAG_DATASET,
    index_dir=DEFAULT_INDEX_DIR,
    manifest_path=DEFAULT_MANIFEST,
    cards_dir=DEFAULT_CARDS_DIR,
    k=3,
    embedder_override=None,
):
    """Consulta o índice ChromaDB real e calcula métricas da Parte B."""
    import chromadb

    dados = yaml.safe_load(Path(rag_dataset_path).read_text(encoding="utf-8"))
    perguntas = dados["perguntas"]

    embedder_nome = embedder_override
    if not embedder_nome:
        params = json.loads(Path(manifest_path).read_text(encoding="utf-8"))["parametros"]
        embedder_nome = params["embedder"]

    col = chromadb.PersistentClient(path=str(index_dir)).get_collection(COLECAO)
    embedder = get_embedder(embedder_nome)
    vetores = embedder.encode([p["pergunta"] for p in perguntas])
    res = col.query(query_embeddings=vetores, n_results=k)

    recuperados_por_id = {
        p["id"]: metas for p, metas in zip(perguntas, res["metadatas"])
    }

    cartoes_por_tipo = {}
    tipos_oficiais = []
    cdir = Path(cards_dir)
    if cdir.exists():
        tipos_arq = cdir / "_tipos_desvio.yaml"
        if tipos_arq.exists():
            tipos_oficiais = yaml.safe_load(tipos_arq.read_text(encoding="utf-8")).get("tipos", [])
        for _, card in carregar_cartoes(cdir):
            if card.get("tipo_desvio"):
                cartoes_por_tipo[card["tipo_desvio"]] = card

    relatorio = avaliar_resultados_rag(
        perguntas, recuperados_por_id, k=k, cartoes_por_tipo=cartoes_por_tipo, tipos_oficiais=tipos_oficiais
    )
    relatorio["embedder"] = embedder_nome
    relatorio["index_chunks"] = col.count()
    return relatorio


def _escopo_esperado_pergunta(pergunta):
    """Infere o escopo esperado da pergunta a partir de `secoes_esperadas` (sem ler `secoes_proibidas`)."""
    secoes = pergunta.get("secoes_esperadas") or []
    escopos = {inferir_escopo(s) for s in secoes}
    if escopos == {"checkout"}:
        return "checkout"
    if escopos == {"telemarketing"}:
        return "telemarketing"
    return "general"


def avaliar_rejeicao_fora_escopo(perguntas_oos, recuperados_oos_por_id):
    """Calcula a taxa de rejeição de perguntas fora do escopo (esperado: 0 chunks recuperados)."""
    total = len(perguntas_oos)
    rejeitadas = 0
    falsos_positivos = []
    for p in perguntas_oos:
        hits = recuperados_oos_por_id.get(p["id"]) or []
        if len(hits) == 0:
            rejeitadas += 1
        else:
            falsos_positivos.append(
                {
                    "id": p["id"],
                    "tema": p.get("tema", ""),
                    "n_recuperados": len(hits),
                }
            )
    taxa = round(rejeitadas / total, 4) if total > 0 else 0.0
    return {
        "total_fora_escopo": total,
        "rejeitadas": rejeitadas,
        "out_of_scope_rejection_rate": taxa,
        "falsos_positivos": falsos_positivos,
    }


def comparar_modos_rag(
    rag_dataset_path=DEFAULT_RAG_DATASET,
    index_dir=DEFAULT_INDEX_DIR,
    manifest_path=DEFAULT_MANIFEST,
    corpus_chunks_path=DEFAULT_CORPUS_CHUNKS,
    cards_dir=DEFAULT_CARDS_DIR,
    k=3,
    embedder_override=None,
    modos=MODOS_RAG,
):
    """Avalia lado a lado as 4 variantes do HybridRetriever (vector, vector_filtered, bm25_filtered, hybrid_filtered)."""
    backend_dir = str(EVALS_DIR.parent / "backend")
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)
    from app.rag.retriever import HybridRetriever

    dados = yaml.safe_load(Path(rag_dataset_path).read_text(encoding="utf-8"))
    perguntas = dados["perguntas"]
    perguntas_oos = dados.get("perguntas_fora_escopo") or []
    gerais = [p for p in perguntas if _escopo_esperado_pergunta(p) == "general"]
    anexos = [p for p in perguntas if _escopo_esperado_pergunta(p) != "general"]

    retriever = HybridRetriever(
        chroma_persist_dir=index_dir,
        corpus_chunks_path=corpus_chunks_path,
        kb_manifest_path=manifest_path,
        embedder_override=embedder_override,
    )
    st = retriever.status()

    cartoes_por_tipo = {}
    tipos_oficiais = []
    cdir = Path(cards_dir)
    if cdir.exists():
        tipos_arq = cdir / "_tipos_desvio.yaml"
        if tipos_arq.exists():
            tipos_oficiais = yaml.safe_load(tipos_arq.read_text(encoding="utf-8")).get("tipos", [])
        for _, card in carregar_cartoes(cdir):
            if card.get("tipo_desvio"):
                cartoes_por_tipo[card["tipo_desvio"]] = card

    por_modo = {}
    for modo in modos:
        recuperados_por_id = {}
        for p in perguntas:
            escopo_q = "all" if modo == "vector" else _escopo_esperado_pergunta(p)
            hits = retriever.retrieve(p["pergunta"], top_k=k, mode=modo, scope=escopo_q)
            recuperados_por_id[p["id"]] = [
                {
                    "document_id": h.document_id,
                    "section": h.section or "unspecified",
                    "scope": h.scope,
                    "page": h.page,
                }
                for h in hits
            ]

        recuperados_oos_por_id = {}
        for p in perguntas_oos:
            escopo_oos = "all" if modo == "vector" else "auto"
            hits_oos = retriever.retrieve(p["pergunta"], top_k=k, mode=modo, scope=escopo_oos)
            recuperados_oos_por_id[p["id"]] = [
                {
                    "document_id": h.document_id,
                    "section": h.section or "unspecified",
                    "scope": h.scope,
                    "page": h.page,
                }
                for h in hits_oos
            ]

        res_total = avaliar_resultados_rag(
            perguntas, recuperados_por_id, k=k, cartoes_por_tipo=cartoes_por_tipo, tipos_oficiais=tipos_oficiais
        )
        res_gerais = avaliar_resultados_rag(gerais, recuperados_por_id, k=k)
        res_anexos = avaliar_resultados_rag(anexos, recuperados_por_id, k=k)
        res_oos = avaliar_rejeicao_fora_escopo(perguntas_oos, recuperados_oos_por_id)
        por_modo[modo] = {
            "total": res_total,
            "gerais": res_gerais,
            "anexos": res_anexos,
            "fora_escopo": res_oos,
        }

    return {
        "k": k,
        "total_perguntas": len(perguntas),
        "n_gerais": len(gerais),
        "n_anexos": len(anexos),
        "n_fora_escopo": len(perguntas_oos),
        "embedder": st.get("embedder"),
        "embedder_kind": st.get("embedder_kind"),
        "chroma_chunks": st.get("chroma_chunks", 0),
        "corpus_chunks": st.get("corpus_chunks", 0),
        "nota_metodologica": (
            f"Conjunto controlado pequeno (n={len(perguntas)}: {len(gerais)} gerais com scope='general' + "
            f"{len(anexos)} especificas de Anexo I/II com scope='checkout'/'telemarketing'; "
            f"rejeicao fora do escopo avaliada separadamente em n={len(perguntas_oos)} perguntas nao ergonomicas). "
            "Parametro RRF k=60 mantido no padrao da literatura."
        ),
        "modos": por_modo,
    }


def imprimir_comparacao_modos_rag(comp):
    k = comp["k"]
    print(f"=== COMPARACAO DE MODOS RAG (k={k}, n_validas={comp['total_perguntas']}, n_fora_escopo={comp.get('n_fora_escopo', 0)}) ===")
    print(
        f"Embedder: {comp['embedder']} ({comp.get('embedder_kind', '?')}) | ChromaDB: {comp['chroma_chunks']} chunks | "
        f"Corpus BM25: {comp['corpus_chunks']} chunks"
    )
    print(f"NOTA: {comp['nota_metodologica']}")
    print("")

    def _bloco(titulo, chave):
        print(f"-- {titulo} --")
        print(f"{'Modo':<18} {'Prec@k':>7} {'Hit@k':>7} {'F1@k':>7} {'MRR@k':>7} {'Vaz(chk)':>10} {'Vaz(q)':>10}")
        print("-" * 72)
        for modo, dados in comp["modos"].items():
            r = dados[chave]
            vaz_c = f"{r['fpr_vazamento_secao_proibida_chunks']:.4f}"
            vaz_q = f"{r['fpr_vazamento_secao_proibida_consultas']:.4f}"
            print(
                f"{modo:<18} {r['precision_at_k']:>7.4f} {r['hit_rate_at_k']:>7.4f} "
                f"{r['f1_at_k']:>7.4f} {r['mrr']:>7.4f} {vaz_c:>10} {vaz_q:>10}"
            )
        print("")

    _bloco(f"CONSOLIDADO VALIDAS (n={comp['total_perguntas']})", "total")
    _bloco(f"SUBCONJUNTO GERAL / ESCRITORIO + OMS (n={comp['n_gerais']}, scope='general')", "gerais")
    _bloco(f"SUBCONJUNTO ANEXOS ESPECIFICOS NR-17 (n={comp['n_anexos']}, scope='checkout'/'telemarketing')", "anexos")

    if comp.get("n_fora_escopo", 0) > 0:
        print(f"-- REJEICAO FORA DO ESCOPO (n={comp['n_fora_escopo']}, esperado: 0 chunks / insufficient_evidence) --")
        print(f"{'Modo':<18} {'Rejeitadas':>12} {'out_of_scope_rejection_rate':>29}  Falsos positivos")
        print("-" * 78)
        for modo, dados in comp["modos"].items():
            oos = dados["fora_escopo"]
            fps = [x["id"] for x in oos["falsos_positivos"]]
            frac = f"{oos['rejeitadas']}/{oos['total_fora_escopo']}"
            print(f"{modo:<18} {frac:>12} {oos['out_of_scope_rejection_rate']:>29.4f}  {fps or '-'}")
        print("")


def imprimir_relatorio_postura(rel):
    m = rel["metricas"]
    n_classes_tot = len(m["por_classe"])
    n_classes_macro = len(m["classes_avaliadas_macro"])
    print("=== AVALIACAO PARTE A — DESVIOS POSTURAIS (RNF07) ===")
    print(f"AVISO: {rel['aviso_escopo']}")
    print(
        f"Motor: {rel['engine_path']} (v{rel['engine_version']}) | "
        f"Dataset: {rel['dataset_tipo']} v{rel['dataset_versao']} | "
        f"Cenarios: {m['total_cenarios']} ({m['n_total_positivos']} positivos, {m['n_total_negativos']} negativos)"
    )
    print("")
    print(f"{'Classe':<20} {'n':>3} {'TP':>4} {'FP':>4} {'FN':>4} {'TN':>4} {'Prec':>7} {'Rec':>7} {'F1':>7} {'FPR':>7}")
    print("-" * 76)
    for cls, s in m["por_classe"].items():
        marca = " (n=0)" if s["n"] == 0 else ""
        print(
            f"{cls:<20} {s['n']:>3} {s['tp']:>4} {s['fp']:>4} {s['fn']:>4} {s['tn']:>4} "
            f"{s['precision']:>7.4f} {s['recall']:>7.4f} {s['f1']:>7.4f} {s['fpr']:>7.4f}{marca}"
        )
    print("-" * 76)
    mac = m["macro"]
    mic = m["micro"]
    b = m["binario_alerta"]
    macro_label = f"MACRO ({n_classes_macro}/{n_classes_tot} cls)"
    print(f"{macro_label:<20} {'-':>3} {'-':>4} {'-':>4} {'-':>4} {'-':>4} {mac['precision']:>7.4f} {mac['recall']:>7.4f} {mac['f1']:>7.4f} {mac['fpr']:>7.4f}")
    print(f"{'MICRO':<20} {m['n_total_positivos']:>3} {mic['tp']:>4} {mic['fp']:>4} {mic['fn']:>4} {mic['tn']:>4} {mic['precision']:>7.4f} {mic['recall']:>7.4f} {mic['f1']:>7.4f} {mic['fpr']:>7.4f}")
    print(f"{'BINARIO_ALERTA':<20} {m['n_total_positivos']:>3} {b['tp']:>4} {b['fp']:>4} {b['fn']:>4} {b['tn']:>4} {b['precision']:>7.4f} {b['recall']:>7.4f} {b['f1']:>7.4f} {b['fpr']:>7.4f}")
    print("")
    if m["classes_sem_suporte"]:
        print("AVISO: Classes sem suporte no dataset (n=0):", ", ".join(m["classes_sem_suporte"]))
    print(
        f"Frames LOW_CONFIDENCE: {m['taxa_frames_baixa_confianca'] * 100:.2f}% | "
        f"Latencia media por cenario (motor puro Node.js): {m['latencia_media_cenario_ms']:.3f} ms"
    )
    if m["falsos_positivos"]:
        print("Falsos positivos:", [x["id"] for x in m["falsos_positivos"]])
    if m["falsos_negativos"]:
        print("Falsos negativos:", [x["id"] for x in m["falsos_negativos"]])
    print("")


def imprimir_relatorio_rag(rel):
    k = rel["k"]
    print(f"=== AVALIACAO PARTE B — RECUPERACAO RAG E CARTOES (k={k}) ===")
    print(f"Embedder: {rel['embedder']} | Chunks no indice: {rel['index_chunks']} | Perguntas: {rel['total_perguntas']}")
    print("")
    print(f"Precision@{k} (chunks relevantes / {k}):           {rel['precision_at_k']:.4f}")
    print(f"Recall@{k} / Hit Rate@{k} (consultas com acerto):  {rel['hit_rate_at_k']:.4f}")
    print(f"F1@{k} (media harmonica Prec@{k} e Hit@{k}):       {rel['f1_at_k']:.4f}")
    print(f"MRR@{k}:                                         {rel['mrr']:.4f}")
    print(
        f"FPR vazamento secao proibida (chunks):          "
        f"{rel['fpr_vazamento_secao_proibida_chunks']:.4f} "
        f"({rel['chunks_vazamento']}/{rel['chunks_avaliados_com_proibicao']})"
    )
    print(
        f"FPR vazamento secao proibida (consultas):       "
        f"{rel['fpr_vazamento_secao_proibida_consultas']:.4f} "
        f"({rel['consultas_com_vazamento']}/{rel['consultas_com_proibicao']})"
    )
    if rel.get("cobertura_cartoes"):
        cc = rel["cobertura_cartoes"]
        print(
            f"Cobertura de cartoes (inclui BREAK_NEEDED):     "
            f"{cc['tipos_com_cartao']}/{cc['tipos_oficiais']} tipos "
            f"| divergencias={len(cc['divergencias_mapeamento'])}"
        )
    print("")
    print(f"{'ID':<8} {'Hit':>3} {'P@k':>6} {'MRR':>6} {'Vaz?':>5}  Top-1 recuperado")
    print("-" * 78)
    for d in rel["detalhes"]:
        top1 = d["recuperados"][0] if d["recuperados"] else {}
        top1_str = f"{top1.get('document_id', '?')} [{top1.get('section', '?')}] p.{top1.get('page', '?')}"
        vaz = "SIM" if d["vazamento_secao_proibida"] else "nao"
        print(f"{d['id']:<8} {d['hit_at_k']:>3} {d['precision_at_k']:>6.2f} {d['mrr']:>6.2f} {vaz:>5}  {top1_str}")
    print("")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--parte", choices=("postura", "rag", "tudo"), default="tudo")
    ap.add_argument("-k", type=int, default=3)
    ap.add_argument("--postura-dataset", default=str(DEFAULT_POSTURA_DATASET))
    ap.add_argument("--rag-dataset", default=str(DEFAULT_RAG_DATASET))
    ap.add_argument("--index-dir", default=str(DEFAULT_INDEX_DIR))
    ap.add_argument("--manifest", default=str(DEFAULT_MANIFEST))
    ap.add_argument("--corpus-chunks", default=str(DEFAULT_CORPUS_CHUNKS))
    ap.add_argument("--cards-dir", default=str(DEFAULT_CARDS_DIR))
    ap.add_argument("--embedder", default=None, help="sobrescreve o embedder do manifest (ex.: 'hash' em testes)")
    ap.add_argument(
        "--comparar-modos",
        action="store_true",
        help="compara lado a lado vector, vector_filtered, bm25_filtered e hybrid_filtered via HybridRetriever",
    )
    ap.add_argument("--out", default=None, help="grava o relatorio completo em JSON apenas quando informado")
    a = ap.parse_args(argv)

    saida = {}
    if a.parte in ("postura", "tudo"):
        rel_postura = avaliar_postura(a.postura_dataset)
        imprimir_relatorio_postura(rel_postura)
        saida["postura"] = rel_postura

    if a.parte in ("rag", "tudo"):
        if a.comparar_modos:
            comp = comparar_modos_rag(
                a.rag_dataset,
                index_dir=a.index_dir,
                manifest_path=a.manifest,
                corpus_chunks_path=a.corpus_chunks,
                cards_dir=a.cards_dir,
                k=a.k,
                embedder_override=a.embedder,
            )
            imprimir_comparacao_modos_rag(comp)
            saida["rag_comparacao_modos"] = comp
        else:
            rel_rag = avaliar_rag(
                a.rag_dataset,
                index_dir=a.index_dir,
                manifest_path=a.manifest,
                cards_dir=a.cards_dir,
                k=a.k,
                embedder_override=a.embedder,
            )
            imprimir_relatorio_rag(rel_rag)
            saida["rag"] = rel_rag

    if a.out:
        out_path = Path(a.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(saida, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"[SALVO] Relatorio gravado em {out_path}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
