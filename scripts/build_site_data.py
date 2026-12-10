"""Build the small data files the public dashboard reads (docs/data/).

Usage: python3 scripts/build_site_data.py data/processed money-in-politics/data/tags docs/data

Run scripts/compliance.py first, so ptr_timeliness.parquet includes every transcribed scanned row.
Outputs:
  trades.csv     one row per trade (e-filed and scanned), with timeliness and tag matches
  members.csv    one row per member with at least one trade
  filings.csv    one row per trade report: filed date, format, link to the Clerk's PDF
  tag_lists.csv  the company lists, with their sources
  tag_hits.csv   one row per trade x matching tagged company (direct or parent match)
  summary.json   headline numbers and the build date
"""
import csv
import datetime as dt
import json
import os
import re
import sys

import duckdb
import pandas as pd

PROC, TAGS, OUT = sys.argv[1:4]
os.makedirs(OUT, exist_ok=True)
q = lambda s: duckdb.sql(s).df()

t = q(f"""
select t.filing_id, t.line_no, t.source, t.bioguide_id, t.owner, t.asset_name, t.ticker, t.tx_type,
       t.tx_date, t.filed_date, t.days_late, t.timeliness, t.data_issues, t.amount_low, t.amount_high
from '{PROC}/ptr_timeliness.parquet' t
""")
t = t[t.bioguide_id.notna()].copy()
t["ticker"] = t.ticker.fillna("").str.strip().str.upper()
t["asset_name"] = t.asset_name.fillna("").str.replace(r"\s+", " ", regex=True).str.strip().str.slice(0, 90)
TX = {"purchase": "P", "sale": "S", "partial sale": "PS", "exchange": "E"}
t["tx"] = t.tx_type.map(TX).fillna("")
BAND = {"on time": "ok", "late (within 30-day grace)": "grace", "late (31-365 days)": "late",
        "late (over 1 year)": "year", "amendment (not assessed)": "amend", "unknown": "unknown"}
t["band"] = t.timeliness.map(BAND).fillna("unknown")
t["date"] = pd.to_datetime(t.tx_date).dt.strftime("%Y-%m-%d").fillna("")
t["lo"] = t.amount_low.fillna(0).astype("int64")
t["hi"] = t.amount_high.fillna(0).astype("int64")
# open-ended ranges ("over $1,000,000", column K) have no high end: count them at their low end
t["hi"] = t[["lo", "hi"]].max(axis=1)
t["late"] = t.days_late.where(t.days_late > 0).round().astype("Int64")
t["src"] = t.source.map({"e-filed": "e", "scanned": "s"})
t["issues"] = t.data_issues.fillna("")
t["id"] = t.filing_id.astype(str) + "-" + t.line_no.astype(str)

# ---- tag matching: by US ticker only (name matching would mislabel too many trades) ----
tags = pd.read_csv(os.path.join(TAGS, "company_tags.csv"), dtype=str).fillna("")
tag_lists = pd.read_csv(os.path.join(TAGS, "tag_lists.csv"), dtype=str).fillna("")
US = r"(?:NYSE American|NYSE|Nasdaq|NASDAQ|OTC|Cboe)"
direct, parent = {}, {}
for _, r in tags.iterrows():
    for tk in re.split(r"[;,/\s]+", r.us_tickers.upper()):
        if tk:
            direct.setdefault(tk, []).append((r.tag_id, r.company))
    m = re.search(rf"\({US}:\s*([A-Z.]+)\)", r.parent_company)
    if m:
        parent.setdefault(m.group(1).upper(), []).append((r.tag_id, r.company))
hits = []
for _, r in t[t.ticker.ne("")].iterrows():
    seen = set()
    for kind, table in (("direct", direct), ("parent", parent)):
        for tag_id, company in table.get(r.ticker, []):
            if (tag_id, kind) in seen:
                continue
            seen.add((tag_id, kind))
            hits.append({"id": r.id, "tag": tag_id, "match": kind, "company": company})
hits = pd.DataFrame(hits, columns=["id", "tag", "match", "company"])
# a direct match on a list beats a parent match on the same list
hits = hits.sort_values("match").drop_duplicates(["id", "tag"], keep="first")

cols = ["id", "filing_id", "bioguide_id", "date", "tx", "ticker", "asset_name", "owner", "lo", "hi",
        "band", "late", "src", "issues"]
t = t.sort_values(["date", "id"], ascending=[False, True])
t[cols].rename(columns={"filing_id": "f", "bioguide_id": "m", "asset_name": "asset"}).to_csv(
    os.path.join(OUT, "trades.csv"), index=False)
hits.to_csv(os.path.join(OUT, "tag_hits.csv"), index=False)
tag_lists.to_csv(os.path.join(OUT, "tag_lists.csv"), index=False)

m = q(f"select bioguide_id, official_full, party, state, district, chamber, is_current from '{PROC}/member.parquet'")
m = m[m.bioguide_id.isin(t.bioguide_id)].copy()
m["district"] = m.district.astype("Int64")
m.rename(columns={"bioguide_id": "m", "official_full": "name"}).to_csv(os.path.join(OUT, "members.csv"), index=False)

f = q(f"select filing_id, filed_date, report_year, format, source_url from '{PROC}/filing.parquet' where filing_type = 'P'")
f = f[f.filing_id.isin(t.filing_id)]
f.rename(columns={"filing_id": "f", "filed_date": "filed", "report_year": "year", "source_url": "url"}).to_csv(
    os.path.join(OUT, "filings.csv"), index=False)

assessed = t[~t.band.isin(["amend", "unknown"])]
summary = {
    "built": dt.date.today().isoformat(),
    "trades": int(len(t)),
    "members": int(t.bioguide_id.nunique()),
    "filings": int(t.filing_id.nunique()),
    "scanned_trades": int((t.src == "s").sum()),
    "first_trade": t.date[t.date.between("2012-01-01", dt.date.today().isoformat())].min(),
    "last_trade": t.date[t.date.between("2012-01-01", dt.date.today().isoformat())].max(),
    "assessed": int(len(assessed)),
    "late_past_grace": int(assessed.band.isin(["late", "year"]).sum()),
    "late_any": int(assessed.band.isin(["grace", "late", "year"]).sum()),
    # human-rights watch lists only; the healthcare-profit tag is counted on its own
    "tagged_trades": int(hits[hits.tag != "healthcare_profit"].id.nunique()),
    "healthcare_trades": int(hits[hits.tag == "healthcare_profit"].id.nunique()),
    "value_low": int(t.lo.sum()),
    "value_high": int(t.hi.sum()),
}
json.dump(summary, open(os.path.join(OUT, "summary.json"), "w"), indent=1)
print(json.dumps(summary, indent=1))
for fn in sorted(os.listdir(OUT)):
    print(f"{fn:16} {os.path.getsize(os.path.join(OUT, fn)) / 1e6:6.2f} MB")
