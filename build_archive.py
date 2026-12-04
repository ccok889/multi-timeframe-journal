"""Build monthly chart files from Kraken OHLCVT quarterly ZIP archives."""

import csv
import io
import json
import sys
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zipfile import ZipFile


def build(archives):
    output = Path(__file__).with_name('history')
    beijing = timezone(timedelta(hours=8))
    for pair in ('XBTUSD', 'ETHUSD', 'SOLUSD'):
        months = defaultdict(dict)
        for minutes in (1440, 240, 60, 15):
            by_time = {}
            for path in archives:
                with ZipFile(path) as archive:
                    with archive.open(f'{pair}_{minutes}.csv') as raw:
                        for time, open_, high, low, close, volume, _ in csv.reader(io.TextIOWrapper(raw)):
                            by_time[int(time)] = [int(time), *map(float, (open_, high, low, close, volume))]
            for time, candle in sorted(by_time.items()):
                month = datetime.fromtimestamp(time, beijing).strftime('%Y-%m')
                if '2026-01' <= month <= '2026-09':
                    months[month].setdefault(str(minutes), []).append(candle)
        for month, series in months.items():
            path = output / pair / f'{month}.json'
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(series, separators=(',', ':')) + '\n', encoding='utf-8')


if __name__ == '__main__':
    build(sys.argv[1:])
