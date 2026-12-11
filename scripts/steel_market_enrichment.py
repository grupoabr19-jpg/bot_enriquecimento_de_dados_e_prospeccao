"""Enriquece a base comercial com população IBGE e movimentos oficiais do CAGED."""

from __future__ import annotations

import argparse
import csv
import json
import re
import shutil
import subprocess
import tempfile
import unicodedata
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from difflib import SequenceMatcher
from pathlib import Path


IBGE_MUNICIPALITIES_URL = (
    "https://servicodados.ibge.gov.br/api/v1/localidades/municipios"
)
IBGE_POPULATION_URL = (
    "https://apisidra.ibge.gov.br/values/t/6579/n6/all/v/9324/p/{year}"
)
CAGED_FTP_BASE = "ftp://ftp.mtps.gov.br/pdet/microdados/NOVO CAGED"
CAGED_PAGE = (
    "https://www.gov.br/trabalho-e-emprego/pt-br/acesso-a-informacao/"
    "acoes-e-programas/programas-projetos-acoes-obras-e-atividades/"
    "estatisticas-trabalho/microdados-rais-e-caged"
)


def normalize_text(value: str) -> str:
    normalized = "".join(
        character
        for character in unicodedata.normalize("NFD", value.upper())
        if unicodedata.category(character)[0] != "M"
    )
    return re.sub(r"[^A-Z0-9]+", "", normalized)


def parse_brazilian_number(value: str) -> float:
    cleaned = (value or "").strip().replace("R$", "").replace(" ", "")
    if not cleaned:
        return 0.0
    if "," in cleaned:
        cleaned = cleaned.replace(".", "").replace(",", ".")
    return float(cleaned)


def download(url: str, destination: Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "steel-market-enrichment/1.0"})
    with urllib.request.urlopen(request, timeout=120) as response:
        with destination.open("wb") as handle:
            while chunk := response.read(1024 * 1024):
                handle.write(chunk)


def municipality_uf(municipality: dict) -> str:
    microregion = municipality.get("microrregiao") or {}
    mesoregion = microregion.get("mesorregiao") or {}
    uf = mesoregion.get("UF")
    if uf:
        return str(uf["sigla"])
    immediate = municipality.get("regiao-imediata") or {}
    intermediate = immediate.get("regiao-intermediaria") or {}
    return str(intermediate["UF"]["sigla"])


def resolve_municipalities(
    cities: set[tuple[str, str]], municipalities: list[dict]
) -> tuple[dict[tuple[str, str], dict], list[dict]]:
    by_uf: dict[str, list[dict]] = defaultdict(list)
    for municipality in municipalities:
        by_uf[municipality_uf(municipality)].append(municipality)

    aliases = {
        ("EMBU", "SP"): "Embu das Artes",
        ("BRANGACA PAULISTA", "SP"): "Bragança Paulista",
        ("DELFIN MOREIRA", "MG"): "Delfim Moreira",
        ("MOGI MIRIM", "SP"): "Mogi Mirim",
        ("MOGI-GUACU", "SP"): "Mogi Guaçu",
        ("MOGI-MIRIM", "SP"): "Mogi Mirim",
        ("SOA BERNARDO DO CAMPO", "SP"): "São Bernardo do Campo",
    }
    resolved: dict[tuple[str, str], dict] = {}
    errors: list[dict] = []

    for city, uf in sorted(cities):
        candidates = by_uf.get(uf, [])
        requested = aliases.get((city, uf), city)
        exact = [
            municipality
            for municipality in candidates
            if normalize_text(municipality["nome"]) == normalize_text(requested)
        ]
        if exact:
            resolved[(city, uf)] = exact[0]
            continue

        ranked = sorted(
            (
                (
                    SequenceMatcher(
                        None,
                        normalize_text(requested),
                        normalize_text(municipality["nome"]),
                    ).ratio(),
                    municipality,
                )
                for municipality in candidates
            ),
            reverse=True,
            key=lambda item: item[0],
        )
        if ranked and ranked[0][0] >= 0.90:
            resolved[(city, uf)] = ranked[0][1]
            continue

        candidates_text = ", ".join(
            f"{municipality['nome']} ({score:.2f})"
            for score, municipality in ranked[:3]
        )
        errors.append(
            {
                "cidade": city,
                "uf": uf,
                "motivo": (
                    "Sem correspondência oficial confiável"
                    if not candidates_text
                    else f"Correspondências sugeridas: {candidates_text}"
                ),
            }
        )
    return resolved, errors


def load_population(
    population_year: int,
) -> dict[int, int]:
    request = urllib.request.Request(
        IBGE_POPULATION_URL.format(year=population_year),
        headers={"User-Agent": "steel-market-enrichment/1.0"},
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        payload = json.load(response)

    values: dict[int, int] = {}
    for row in payload[1:]:
        try:
            municipality_id = int(row["D1C"])
            population = int(str(row["V"]).replace(".", "").replace(",", ""))
        except (KeyError, TypeError, ValueError):
            continue
        values[municipality_id] = population
    return values


def download_caged(competence: str, destination: Path) -> Path:
    archive = destination / f"CAGEDMOV{competence}.7z"
    url = f"{CAGED_FTP_BASE}/{competence[:4]}/{competence}/CAGEDMOV{competence}.7z"
    download(url, archive)
    extraction_directory = destination / "caged"
    extraction_directory.mkdir()
    seven_zip = shutil.which("7z") or shutil.which("7za")
    if seven_zip:
        subprocess.run(
            [seven_zip, "x", "-y", f"-o{extraction_directory}", str(archive)],
            check=True,
            stdout=subprocess.DEVNULL,
        )
    else:
        subprocess.run(
            ["tar", "-xf", str(archive), "-C", str(extraction_directory)],
            check=True,
            stdout=subprocess.DEVNULL,
        )
    return extraction_directory / f"CAGEDMOV{competence}.txt"


def aggregate_caged(
    caged_path: Path,
    municipality_codes: set[int],
) -> dict[int, dict[str, int]]:
    aggregates = {
        code: {
            "admissoes": 0,
            "desligamentos": 0,
            "saldo": 0,
            "admissoes_metal": 0,
            "desligamentos_metal": 0,
            "saldo_metal": 0,
        }
        for code in municipality_codes
    }
    with caged_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle, delimiter=";")
        for row in reader:
            try:
                municipality_code = int(row["município"])
            except (KeyError, ValueError):
                continue
            if municipality_code not in aggregates:
                continue

            balance = int(row["saldomovimentação"])
            is_metal = str(row["subclasse"]).startswith(("24", "25"))
            aggregate = aggregates[municipality_code]
            aggregate["saldo"] += balance
            if balance > 0:
                aggregate["admissoes"] += balance
            else:
                aggregate["desligamentos"] += abs(balance)
            if is_metal:
                aggregate["saldo_metal"] += balance
                if balance > 0:
                    aggregate["admissoes_metal"] += balance
                else:
                    aggregate["desligamentos_metal"] += abs(balance)
    return aggregates


def read_base_csv(path: Path) -> list[dict]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        sample = handle.read(8192)
        handle.seek(0)
        try:
            delimiter = csv.Sniffer().sniff(sample, delimiters=";,").delimiter
        except csv.Error:
            delimiter = ";"
        return list(csv.DictReader(handle, delimiter=delimiter))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-csv", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--caged-competence", default="202610")
    parser.add_argument("--population-year", type=int, default=2025)
    args = parser.parse_args()

    rows = read_base_csv(Path(args.base_csv))
    cities = {
        (row["cidade"].strip().upper(), row["uf"].strip().upper())
        for row in rows
        if row.get("cidade", "").strip()
    }
    sales = defaultdict(lambda: {"volume": 0.0, "value": 0.0})
    for row in rows:
        key = (row["cidade"].strip().upper(), row["uf"].strip().upper())
        if not key[0]:
            continue
        sales[key]["volume"] += parse_brazilian_number(row.get("volume_kg", ""))
        sales[key]["value"] += parse_brazilian_number(row.get("valor_brl", ""))

    with urllib.request.urlopen(
        urllib.request.Request(
            IBGE_MUNICIPALITIES_URL,
            headers={"User-Agent": "steel-market-enrichment/1.0"},
        ),
        timeout=120,
    ) as response:
        municipalities = json.load(response)
    resolved, errors = resolve_municipalities(cities, municipalities)
    population = load_population(args.population_year)

    municipality_codes = {
        int(str(municipality["id"])[:-1])
        for municipality in resolved.values()
    }
    generated_at = datetime.now(timezone.utc).isoformat()
    with tempfile.TemporaryDirectory(prefix="caged-download-") as temporary:
        caged_path = download_caged(args.caged_competence, Path(temporary))
        caged = aggregate_caged(caged_path, municipality_codes)

    municipality_rows = []
    for key, municipality in resolved.items():
        municipality_id = int(municipality["id"])
        caged_code = int(str(municipality_id)[:-1])
        population_value = population.get(municipality_id)
        if not population_value:
            errors.append(
                {
                    "cidade": key[0],
                    "uf": key[1],
                    "motivo": "População estimada não encontrada no IBGE.",
                }
            )
            continue
        city_sales = sales[key]
        caged_values = caged[caged_code]
        municipality_rows.append(
            {
                "key": f"{key[0]}|{key[1]}",
                "cidade": key[0],
                "uf": key[1],
                "municipioIbgeId": municipality_id,
                "populacao": population_value,
                "anoPopulacao": args.population_year,
                "volumeKg": round(city_sales["volume"], 6),
                "valorBrl": round(city_sales["value"], 6),
                "ticketBrl": (
                    round(city_sales["value"] / city_sales["volume"], 6)
                    if city_sales["volume"]
                    else 0
                ),
                "consumoAcoKgCapita": round(
                    city_sales["volume"] / population_value,
                    6,
                ),
                "cagedCompetencia": args.caged_competence,
                "cagedAdmissoes": caged_values["admissoes"],
                "cagedDesligamentos": caged_values["desligamentos"],
                "cagedSaldo": caged_values["saldo"],
                "cagedAdmissoesMetal": caged_values["admissoes_metal"],
                "cagedDesligamentosMetal": caged_values["desligamentos_metal"],
                "cagedSaldoMetal": caged_values["saldo_metal"],
            }
        )

    sources = [
        {
            "nome": "IBGE SIDRA",
            "tipo": "API oficial",
            "url": IBGE_POPULATION_URL.format(year=args.population_year),
            "periodo": str(args.population_year),
            "uso": "Estimativa populacional municipal.",
        },
        {
            "nome": "MTE Novo CAGED",
            "tipo": "Microdados oficiais",
            "url": CAGED_PAGE,
            "periodo": args.caged_competence,
            "uso": "Admissões, desligamentos e saldo por município e setor metal.",
        },
        {
            "nome": "Instituto Aço Brasil",
            "tipo": "Página institucional",
            "url": "https://institutoacobrasil.net.br/estatisticas/",
            "periodo": "Atualização periódica",
            "uso": "Referência contextual do mercado siderúrgico brasileiro.",
        },
        {
            "nome": "World Steel Association",
            "tipo": "Página estatística",
            "url": "https://worldsteel.org/steel-topics/statistics/",
            "periodo": "Atualização periódica",
            "uso": "Referência internacional de estatísticas do aço.",
        },
        {
            "nome": "Comex Stat",
            "tipo": "API/painel oficial",
            "url": "https://comexstat.mdic.gov.br/",
            "periodo": "Atualização periódica",
            "uso": "Referência para comércio exterior de produtos siderúrgicos.",
        },
    ]
    output = {
        "generatedAt": generated_at,
        "cagedCompetencia": args.caged_competence,
        "populationYear": args.population_year,
        "municipalities": municipality_rows,
        "sources": sources,
        "errors": errors,
    }
    Path(args.output).write_text(
        json.dumps(output, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "municipalities": len(municipality_rows),
                "errors": len(errors),
                "caged_competence": args.caged_competence,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
