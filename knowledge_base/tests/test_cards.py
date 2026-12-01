from knowledge_base.cards import (
    DEFAULT_FRONTEND_CARDS_OUT,
    gerar_typescript_cartoes,
    main,
    normalizar,
    validar_cartao,
)

FONTES = {"oms": {"id": "oms", "versao": "2020", "arquivo_local": "oms.txt"}}
PAGINAS = {"oms": [normalizar("Primeira página. Reduzir o tempo sedentário é recomendado."),
                   normalizar("Segunda página.\nA atividade física regular traz benefícios.")]}
TIPOS = {"anteriorizacao_cabeca"}


def cartao(**extra):
    base = {"id": "c1", "tipo_desvio": "anteriorizacao_cabeca", "texto_curto": "Ajuste a postura.",
            "fonte_id": "oms", "trecho": "Reduzir o tempo sedentário é recomendado.",
            "versao_fonte": "2020", "versao_cartao": "1", "status": "aprovado"}
    base.update(extra)
    return base


def test_cartao_valido():
    assert validar_cartao(cartao(), FONTES, PAGINAS, TIPOS) == ([], [])


def test_normalizacao_ignora_caixa_espacos_e_quebras():
    erros, avisos = validar_cartao(cartao(trecho="A ATIVIDADE   física\nregular traz benefícios."),
                                   FONTES, PAGINAS, TIPOS)
    assert erros == [] and avisos == []


def test_trecho_inexistente_aprovado_e_erro_rascunho_e_aviso():
    erros, _ = validar_cartao(cartao(trecho="frase que não existe"), FONTES, PAGINAS, TIPOS)
    assert any("não encontrado" in e for e in erros)
    erros, avisos = validar_cartao(cartao(trecho="frase que não existe", status="rascunho"), FONTES, PAGINAS, TIPOS)
    assert erros == [] and any("não encontrado" in a for a in avisos)


def test_pagina_informada_deve_conter_o_trecho():
    assert validar_cartao(cartao(pagina=1), FONTES, PAGINAS, TIPOS) == ([], [])
    erros, _ = validar_cartao(cartao(pagina=2), FONTES, PAGINAS, TIPOS)
    assert any("página 2" in e for e in erros)
    erros, _ = validar_cartao(cartao(pagina=9), FONTES, PAGINAS, TIPOS)
    assert any("fora do intervalo" in e for e in erros)


def test_versao_da_fonte_diferente():
    erros, _ = validar_cartao(cartao(versao_fonte="2019"), FONTES, PAGINAS, TIPOS)
    assert any("versao_fonte" in e for e in erros)


def test_campos_obrigatorios_tipo_fonte_e_tamanhos():
    erros, _ = validar_cartao({"id": "x"}, FONTES, PAGINAS, TIPOS)
    assert "campos obrigatórios ausentes" in erros[0]
    erros, _ = validar_cartao(cartao(tipo_desvio="outro"), FONTES, PAGINAS, TIPOS)
    assert any("tipo_desvio" in e for e in erros)
    erros, _ = validar_cartao(cartao(fonte_id="nao_existe"), FONTES, PAGINAS, TIPOS)
    assert any("não existe em sources.yaml" in e for e in erros)
    erros, _ = validar_cartao(cartao(trecho="a" * 401), FONTES, PAGINAS, TIPOS)
    assert any("trecho com mais de" in e for e in erros)


def test_arquivo_da_fonte_ausente():
    erros, _ = validar_cartao(cartao(), FONTES, {"oms": None}, TIPOS)
    assert any("ausente" in e for e in erros)


def test_cli_ponta_a_ponta(tmp_path):
    raw, cards = tmp_path / "raw", tmp_path / "cards"
    raw.mkdir(); cards.mkdir()
    (raw / "oms.txt").write_text("Reduzir o tempo sedentário é recomendado.", encoding="utf-8")
    (tmp_path / "s.yaml").write_text(
        'fontes:\n  - id: oms\n    arquivo_local: oms.txt\n    versao: "2020"\n', encoding="utf-8")
    (cards / "_tipos_desvio.yaml").write_text("tipos:\n  - anteriorizacao_cabeca\n", encoding="utf-8")
    (cards / "_template.yaml").write_text("id: ignorado\n", encoding="utf-8")
    ok = ('id: a\ntipo_desvio: anteriorizacao_cabeca\ntexto_curto: ok\nfonte_id: oms\n'
          'trecho: "Reduzir o tempo sedentário é recomendado."\nversao_fonte: "2020"\n'
          'versao_cartao: "1"\nstatus: aprovado\n')
    (cards / "a.yaml").write_text(ok, encoding="utf-8")
    args = ["--cards-dir", str(cards), "--sources", str(tmp_path / "s.yaml"), "--raw-dir", str(raw), "--source", "pdf"]
    assert main(args) == 0
    (cards / "b.yaml").write_text(ok, encoding="utf-8")  # mesmo id: duplicado
    assert main(args) == 1


def test_cartoes_reais_validam_contra_corpus_versionado():
    # Valida todos os cartões reais do repositório contra knowledge_base/corpus/chunks.jsonl sem PDFs
    assert main(["--source", "corpus"]) == 0


def test_corpus_falha_quando_trecho_inexistente(tmp_path):
    import json

    cards_dir = tmp_path / "cards"
    cards_dir.mkdir()
    (cards_dir / "_tipos_desvio.yaml").write_text("tipos:\n  - FORWARD_HEAD\n", encoding="utf-8")
    (tmp_path / "sources.yaml").write_text(
        'fontes:\n  - id: nr17\n    arquivo_local: nr17.pdf\n    versao: "Portaria MTP nº 4.219/2022"\n',
        encoding="utf-8",
    )
    corpus = tmp_path / "chunks.jsonl"
    corpus.write_text(
        json.dumps({
            "id": "nr17-p7-c0-abc",
            "text": "17.7.3.1 Os equipamentos devem ter condições de mobilidade suficiente.",
            "metadata": {"document_id": "nr17", "page": 7, "chunk": 0, "section": "17.7"},
        }, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    # Cartão válido (mesmo em rascunho) passa no modo --source corpus
    card_path = cards_dir / "forward-head.yaml"
    card_path.write_text(
        'id: card-fh\ntipo_desvio: FORWARD_HEAD\ntexto_curto: Ajuste a tela.\nfonte_id: nr17\n'
        'pagina: 7\ntrecho: "17.7.3.1 Os equipamentos devem ter condições de mobilidade suficiente."\n'
        'versao_fonte: "Portaria MTP nº 4.219/2022"\nversao_cartao: "1"\nstatus: rascunho\n',
        encoding="utf-8",
    )
    base_args = [
        "--cards-dir", str(cards_dir),
        "--sources", str(tmp_path / "sources.yaml"),
        "--corpus", str(corpus),
        "--source", "corpus",
    ]
    assert main(base_args) == 0

    # Alterar o trecho para texto inexistente no corpus deve falhar com exit code != 0
    card_path.write_text(
        'id: card-fh\ntipo_desvio: FORWARD_HEAD\ntexto_curto: Ajuste a tela.\nfonte_id: nr17\n'
        'pagina: 7\ntrecho: "Trecho inventado que nao existe no corpus oficial."\n'
        'versao_fonte: "Portaria MTP nº 4.219/2022"\nversao_cartao: "1"\nstatus: rascunho\n',
        encoding="utf-8",
    )
    assert main(base_args) != 0


def test_cartao_heuristica_valido_e_proibe_fonte_oficial_falsa():
    heur_ok = {
        "id": "card-pa",
        "tipo_desvio": "anteriorizacao_cabeca",
        "texto_curto": "Ausência detectada.",
        "tipo_fonte": "heuristica",
        "fonte_id": None,
        "versao_fonte": None,
        "trecho": None,
        "aviso_heuristica": "Heurística operacional do ErgoAI sem citação normativa.",
        "versao_cartao": "1",
        "status": "rascunho",
    }
    assert validar_cartao(heur_ok, FONTES, PAGINAS, TIPOS, estrito=True) == ([], [])

    # Proibido atribuir fonte oficial ou trecho em cartão heurístico
    erros, _ = validar_cartao({**heur_ok, "fonte_id": "oms"}, FONTES, PAGINAS, TIPOS, estrito=True)
    assert any("não pode atribuir fonte_id oficial" in e for e in erros)

    erros, _ = validar_cartao({**heur_ok, "trecho": "texto inventado"}, FONTES, PAGINAS, TIPOS, estrito=True)
    assert any("não pode preencher trecho normativo" in e for e in erros)

    # Obrigatório informar aviso_heuristica
    erros, _ = validar_cartao({**heur_ok, "aviso_heuristica": ""}, FONTES, PAGINAS, TIPOS, estrito=True)
    assert any("aviso_heuristica" in e for e in erros)


def test_frontend_knowledge_cards_sincronizado_com_yaml():
    esperado = gerar_typescript_cartoes()
    atual = DEFAULT_FRONTEND_CARDS_OUT.read_text(encoding="utf-8")
    assert atual == esperado, (
        "frontend/src/data/knowledgeCards.ts está fora de sincronia com knowledge_base/cards/*.yaml. "
        "Rode: uv run --project backend python -m knowledge_base.cards --source corpus --export-frontend"
    )
