# Spike events

`events.csv` is the canonical snapshot of the spike register in Google Drive
(file ID `1RXSC3m9xxLB0PUkMXtT7iZa5c_GZbH8v`), retrieved on 2026-12-01. It
contains one event per New York session date and ticker. The stable event key is
`YYYY-MM-DD:TICKER`.

The CSV's OHLCV, percentage, session, share-count, market-cap and public-float
values remain source observations. Blank values remain unknown. `Public_Float`
is denominated in USD; it is not a share count. The CSV does not provide an exact
spike timestamp. `Indeterminate` session values remain unresolved.

An event stays searchable when it matches a trade on the same ticker and date.
The generated event stores the related trade IDs and links to the news context
already reviewed for those trades. It does not duplicate trade accounting or
issuer profiles. Events without a same-day trade have no inherited trade-news
review and remain unreviewed for event-specific context.

`data/generated/spike-index.json` is a rebuildable query index with lookup maps
by date and ticker. Do not edit it by hand. Rebuild and validate it with:

```powershell
python scripts/build_query_data.py
python scripts/build_query_data.py --check
```

Merge an updated or partial source CSV without dropping older events:

```powershell
python scripts/import_spikes.py PATH_TO_SPIKE_CSV
```

New ticker/date events are added idempotently. Changed existing values are
reported and left unapplied unless `--accept-corrections` is supplied. The merge
never deletes historical events. Rebuild the query index after an accepted merge.

## SEC backfills

### BKNG

SEC share-count backfill applied to 168 spike sessions from 2025-05-09 through
2026-03-31. The latest count disclosed before each session was used: 32,540,338
as of 2025-04-21 (2025 Q1 10-Q, filed 2025-04-29); 32,409,885 as of 2025-07-21
(2025 Q2 10-Q, filed 2025-07-29); 32,233,815 as of 2025-10-20 (2025 Q3 10-Q,
filed 2025-10-28); and 31,673,346 as of 2026-02-10 (2025 10-K, filed
2026-02-18). The 10-K reports a 25-for-1 split effective 2026-04-02. Because
these historical spike prices are split-adjusted, the share counts used in the
event register were multiplied by 25 before calculating Market_Cap as shares
outstanding times the event Close. Share counts are last-disclosed references,
not exact daily counts; intervening repurchases are not reconciled. The SEC
10-K reports approximately USD 187.4 billion public float as of 2025-06-30,
but no public-float share count was found; existing Public_Float event values
were preserved without changes.

SEC filings:

- [2025 Q1 10-Q](https://www.sec.gov/Archives/edgar/data/1075531/000107553125000024/bkng-20250331.htm)
- [2025 Q2 10-Q](https://www.sec.gov/Archives/edgar/data/1075531/000107553125000036/bkng-20250630.htm)
- [2025 Q3 10-Q](https://www.sec.gov/Archives/edgar/data/1075531/000107553125000051/bkng-20250930.htm)
- [2025 10-K](https://www.sec.gov/Archives/edgar/data/1075531/000107553126000009/bkng-20251231.htm)
