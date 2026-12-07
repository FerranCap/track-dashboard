# Session metrics

`data/generated/metrics/` contains rebuildable per-ticker summaries for trade and
spike sessions and indexed local charts. Sessions without a usable chart remain
pending. Run `python scripts/build_query_data.py` to refresh them and
`python scripts/build_query_data.py --check` to verify them. The manifest tracks
each ticker's content and inputs. Saving or restoring a chart correction refreshes
the affected ticker and its manifest entry.

The current USD volume metric is the sum of each available minute's corrected
close multiplied by its volume. It is an estimate, not exact trade notional, and
available bars and feeds can cover only part of the market or session. DIRECT.BASIC3
is preferred; XNAS.BASIC is the fallback. Each record retains the source and
checksums for the chart and corrections. Invalid or ambiguous inputs remain
pending. No market data is downloaded by the builder.
