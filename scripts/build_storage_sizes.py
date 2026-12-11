"""Measure repository data storage for the dashboard's architecture map."""
import json
import os
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = Path('data/storage-sizes.json')


def directory_size(path, root=ROOT):
    total = 0
    if not path.is_dir():
        return total
    for current, directories, files in os.walk(path, followlinks=False):
        current_path = Path(current)
        directories[:] = [name for name in directories if not (current_path / name).is_symlink()]
        for name in files:
            item = current_path / name
            if item.is_symlink() or item.relative_to(root).as_posix() == OUTPUT.as_posix():
                continue
            try:
                total += item.stat().st_size
            except FileNotFoundError:
                continue
    return total


def build(root=ROOT):
    data = root / 'data'
    directories = {path.name: directory_size(path, root) for path in sorted(data.iterdir()) if path.is_dir()}
    subdirectories = {
        'pricesTickers': directory_size(data / 'prices' / 'tickers', root),
        'pricesBars': directory_size(data / 'prices' / 'bars', root),
        'pricesComparisons': directory_size(data / 'prices' / 'comparisons', root),
        'pricesManifests': directory_size(data / 'prices' / 'manifests', root),
        'pricesQuotes': directory_size(data / 'prices' / 'quotes', root),
        'pricesRaw': directory_size(data / 'prices' / 'raw', root),
        'updatesCache': directory_size(data / 'updates' / 'cache', root),
        'generatedTickers': directory_size(data / 'generated' / 'tickers', root),
        'generatedNews': directory_size(data / 'generated' / 'news', root),
        'generatedNewsTickers': directory_size(data / 'generated' / 'news' / 'tickers', root),
        'generatedSessions': directory_size(data / 'generated' / 'sessions', root),
        'generatedMetrics': directory_size(data / 'generated' / 'metrics', root),
        'studiesPrecalculated': directory_size(data / 'studies' / 'precalculated', root),
        'studiesMovement': directory_size(data / 'studies' / 'precalculated' / 'movement', root),
        'studiesVolumeWeightedMovement': directory_size(data / 'studies' / 'precalculated' / 'volume_weighted_movement', root),
        'studiesVolumeProfile': directory_size(data / 'studies' / 'precalculated' / 'volume_profile', root),
        'studiesReversion': directory_size(data / 'studies' / 'precalculated' / 'reversion', root),
        'studiesStatistics': directory_size(data / 'studies' / 'statistics', root),
    }
    cache = root / '.cache'
    cache_directories = {path.name: directory_size(path, root) for path in sorted(cache.iterdir()) if path.is_dir() and not path.is_symlink()} if cache.is_dir() else {}
    cache_files = sum(file_size(path) for path in cache.iterdir() if path.is_file() and not path.is_symlink()) if cache.is_dir() else 0
    files = {
        'tradeExports': sum(path.stat().st_size for path in [*data.glob('*.csv'), *(data / 'trades').glob('*.csv')] if path.is_file()),
        'trades': (data / 'trades.json').stat().st_size if (data / 'trades.json').is_file() else 0,
        'journal': (data / 'journal.json').stat().st_size if (data / 'journal.json').is_file() else 0,
        'sessionRisk': (data / 'session-risk.json').stat().st_size if (data / 'session-risk.json').is_file() else 0,
        'dataVersions': file_size(data / 'versions.json'),
        'tickerIdentities': file_size(data / 'reference/ticker-identities.json'),
        'tickerReviewOverrides': file_size(data / 'reference/ticker-review-overrides.json'),
        'researchSummary': file_size(data / 'reference/research-summary.json'),
        'referenceImportAudits': sum(file_size(path) for path in (data / 'reference').glob('import-*-audit.json')),
        'symbolCountries': file_size(data / 'symbol-countries.json'),
        'storageSizes': 0,
        'spikeEvents': file_size(data / 'spikes/events.csv'),
        'tickerProfiles': file_size(data / 'reference/ticker-profiles.csv'),
        'dataCompleteness': file_size(data / 'reference/data-completeness.json'),
        'capitalHistory': file_size(data / 'sec/capital-history.json'),
        'capitalVersion': file_size(data / 'sec/capital-version.json'),
        'tradeCapital': file_size(data / 'sec/trade-capital.json'),
        'newsArticles': file_size(data / 'news/articles.json'),
        'newsContextVersion': file_size(data / 'news/context-version.json'),
        'newsResearch': file_size(data / 'news/research.json'),
        'tradeContext': file_size(data / 'news/trade-context.json'),
        'priceIndex': file_size(data / 'prices/index.json'),
        'priceCorrections': file_size(data / 'prices/chart-corrections.json'),
        'queryManifest': file_size(data / 'generated/manifest.json'),
        'tradeIndex': file_size(data / 'generated/trade-index.json'),
        'spikeIndex': file_size(data / 'generated/spike-index.json'),
        'newsIndex': file_size(data / 'generated/news-index.json'),
        'similarityIndex': file_size(data / 'generated/similarity-index.json'),
        'tickerSummary': file_size(data / 'generated/ticker-summary.json'),
        'updatePacket': file_size(data / 'updates/review-packet.json'),
        'hotkeysV14': file_size(data / 'hotkeys/RRS_Setup_RiskScale_TradeSize_v14.htk'),
        'hotkeysArchive': sum(file_size(path) for path in (data / 'hotkeys').glob('RRS_Setup_RiskScale_TradeSize_v[0-9]*.htk') if path.name != 'RRS_Setup_RiskScale_TradeSize_v14.htk'),
    }
    root_files = sum(path.stat().st_size for path in data.iterdir() if path.is_file()
                     and path.name != OUTPUT.name and not path.is_symlink())
    base_bytes = sum(directories.values()) + root_files
    result = {
        'schemaVersion': 1,
        'scope': 'repository_data_on_disk',
        'generatedAt': datetime.now(timezone.utc).isoformat(),
        'totalBytes': base_bytes,
        'directories': directories,
        'subdirectories': subdirectories,
        'cache': {
            'totalBytes': sum(cache_directories.values()) + cache_files,
            'directories': cache_directories,
            'watchlistCaptures': directory_size(cache / 'watchlist' / 'captures', root),
            'watchlistStudies': directory_size(cache / 'watchlist' / 'studies', root),
            'watchlistEntries': file_size(cache / 'watchlist' / 'entries.json'),
            'rootFiles': cache_files,
        },
        'files': files,
    }
    target = root / OUTPUT
    for _ in range(10):
        serialized = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
        own_size = len(serialized.encode('utf-8'))
        measured_total = base_bytes + own_size
        if measured_total == result['totalBytes'] and own_size == result['files']['storageSizes']:
            break
        result['totalBytes'] = measured_total
        result['files']['storageSizes'] = own_size
    serialized = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
    target.write_bytes(serialized.encode('utf-8'))
    return result


def file_size(path):
    return path.stat().st_size if path.is_file() else 0


if __name__ == '__main__':
    summary = build()
    print(f"Repository data: {summary['totalBytes']} bytes across {len(summary['directories'])} directories.")
