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
        'generatedTickers': directory_size(data / 'generated' / 'tickers', root),
        'generatedSessions': directory_size(data / 'generated' / 'sessions', root),
    }
    files = {
        'tradeExports': sum(path.stat().st_size for path in [*data.glob('*.csv'), *(data / 'trades').glob('*.csv')] if path.is_file()),
        'trades': (data / 'trades.json').stat().st_size if (data / 'trades.json').is_file() else 0,
        'journal': (data / 'journal.json').stat().st_size if (data / 'journal.json').is_file() else 0,
        'sessionRisk': (data / 'session-risk.json').stat().st_size if (data / 'session-risk.json').is_file() else 0,
        'spikeEvents': file_size(data / 'spikes/events.csv'),
        'tickerProfiles': file_size(data / 'reference/ticker-profiles.csv'),
        'dataCompleteness': file_size(data / 'reference/data-completeness.json'),
        'capitalHistory': file_size(data / 'sec/capital-history.json'),
        'tradeCapital': file_size(data / 'sec/trade-capital.json'),
        'newsArticles': file_size(data / 'news/articles.json'),
        'newsResearch': file_size(data / 'news/research.json'),
        'tradeContext': file_size(data / 'news/trade-context.json'),
        'priceIndex': file_size(data / 'prices/index.json'),
        'queryManifest': file_size(data / 'generated/manifest.json'),
        'tradeIndex': file_size(data / 'generated/trade-index.json'),
        'spikeIndex': file_size(data / 'generated/spike-index.json'),
        'updatePacket': file_size(data / 'updates/review-packet.json'),
        'hotkeysV14': file_size(data / 'hotkeys/RRS_Setup_RiskScale_TradeSize_v14.htk'),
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
        'files': files,
    }
    target = root / OUTPUT
    for _ in range(10):
        serialized = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
        measured_total = base_bytes + len(serialized.encode('utf-8'))
        if measured_total == result['totalBytes']:
            break
        result['totalBytes'] = measured_total
    serialized = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
    target.write_text(serialized, encoding='utf-8')
    return result


def file_size(path):
    return path.stat().st_size if path.is_file() else 0


if __name__ == '__main__':
    summary = build()
    print(f"Repository data: {summary['totalBytes']} bytes across {len(summary['directories'])} directories.")
