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
