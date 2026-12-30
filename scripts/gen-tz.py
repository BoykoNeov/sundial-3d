#!/usr/bin/env python3
"""Generate crates/sundial-core/src/tz_data.rs: historical UTC-offset
transitions for ALL IANA zones (~500), from the system tz database,
1899-2035, deduplicated and varint-packed. Re-run when tzdata updates:

    python3 scripts/gen-tz.py

Zone order: the original 13 sundial zones first (stable ids), then the
rest alphabetically. Encoding per unique table:
  varint count
  first entry: zigzag-varint unix ts, zigzag-varint offset_s, varint abbrev*2+dst
  later entries: varint delta_seconds, zigzag-varint offset delta,
                 varint abbrev*2+dst
"""
import pathlib
import struct
import zoneinfo
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

FIRST13 = [
    "UTC", "Europe/Madrid", "Europe/Sofia", "Europe/London",
    "Atlantic/Reykjavik", "Africa/Cairo", "America/Guayaquil",
    "Asia/Singapore", "Australia/Sydney", "Africa/Johannesburg",
    "Arctic/Longyearbyen", "America/New_York", "Pacific/Auckland",
]
START_TS = int(datetime(1899, 1, 1, tzinfo=timezone.utc).timestamp())
END_TS = int(datetime(2035, 1, 1, tzinfo=timezone.utc).timestamp())


def tzif_transitions(path):
    data = path.read_bytes()
    if data[:4] != b"TZif" or data[4:5] not in b"234":
        return []
    def counts(off):
        return struct.unpack(">6l", data[off + 20:off + 44])
    isut, isstd, leap, timecnt, typecnt, charcnt = counts(0)
    size = 44 + timecnt * 4 + timecnt + typecnt * 6 + charcnt \
        + leap * 8 + isstd + isut
    isut, isstd, leap, timecnt, typecnt, charcnt = counts(size)
    off = size + 44
    times = struct.unpack(f">{timecnt}q", data[off:off + timecnt * 8])
    off += timecnt * 8
    idx = data[off:off + timecnt]
    off += timecnt
    types = []
    for _ in range(typecnt):
        gmtoff, isdst, abbrind = struct.unpack(">lbb", data[off:off + 6])
        off += 6
        types.append((gmtoff, isdst, abbrind))
    chars = data[off:off + charcnt]
    def abbr(i):
        return chars[i:chars.index(b"\x00", i)].decode()
    return [(t, types[i][0], bool(types[i][1]), abbr(types[i][2]))
            for t, i in zip(times, idx)]


def state_at(name, ts):
    dt = datetime.fromtimestamp(ts, tz=timezone.utc).astimezone(ZoneInfo(name))
    return (int(dt.utcoffset().total_seconds()), bool(dt.dst()), dt.tzname())


def table_for(name):
    rows = [(START_TS, *state_at(name, START_TS))]
    p = pathlib.Path("/usr/share/zoneinfo/" + name)
    if p.exists():
        for row in tzif_transitions(p):
            if START_TS < row[0] < END_TS and row[1:] != rows[-1][1:]:
                rows.append(row)
    return rows


def varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def zigzag(n):
    return varint((n << 1) ^ (n >> 63) if n >= 0 else ((-n << 1) - 1))


def encode(rows, abbrev_index):
    out = bytearray(varint(len(rows)))
    ts, off, dst, ab = rows[0]
    out += zigzag(ts)
    out += zigzag(off)
    out += varint(abbrev_index[ab] * 2 + (1 if dst else 0))
    prev_ts, prev_off = ts, off
    for ts, off, dst, ab in rows[1:]:
        out += varint(ts - prev_ts)
        out += zigzag(off - prev_off)
        out += varint(abbrev_index[ab] * 2 + (1 if dst else 0))
        prev_ts, prev_off = ts, off
    return bytes(out)


def main():
    all_zones = sorted(zoneinfo.available_timezones())
    zones = FIRST13 + [z for z in all_zones if z not in FIRST13]
    abbrevs = []
    tables = []          # unique encoded blobs
    table_index = {}     # rows tuple -> index
    zone_table = []
    for name in zones:
        rows = table_for(name)
        for _, _, _, ab in rows:
            if ab not in abbrevs:
                abbrevs.append(ab)
        key = tuple(rows)
        if key not in table_index:
            table_index[key] = len(tables)
            tables.append(rows)
        zone_table.append(table_index[key])
    blobs = [encode(rows, {a: i for i, a in enumerate(abbrevs)})
             for rows in tables]
    blob = b"".join(blobs)
    offsets = []
    pos = 0
    for b in blobs:
        offsets.append(pos)
        pos += len(b)
    print(f"{len(zones)} zones, {len(tables)} unique tables, "
          f"{sum(len(r) for r in tables)} transitions, "
          f"{len(blob)} packed bytes, {len(abbrevs)} abbrevs")

    lines = [
        "//! Historical timezone transitions for all IANA zones, generated",
        "//! from the system tz database by scripts/gen-tz.py — do not edit.",
        "//! Coverage 1899-2035; beyond that tz.rs extrapolates (first 13",
        "//! zones by rule, others by their last table state).",
        "",
        "pub static TZ_ABBREVS: &[&str] = &["
        + ", ".join(f'"{a}"' for a in abbrevs) + "];",
        "",
        "pub static TZ_ZONE_NAMES: &[&str] = &[",
    ]
    for i in range(0, len(zones), 4):
        lines.append("    " + " ".join(f'"{z}",' for z in zones[i:i + 4]))
    lines += [
        "];",
        "",
        "/// Zone id -> unique table index.",
        "pub static TZ_ZONE_TABLE: &[u16] = &["
        + ", ".join(str(i) for i in zone_table) + "];",
        "",
        "/// Byte offset of each unique table in TZ_BLOB.",
        "pub static TZ_TABLE_OFFSETS: &[u32] = &["
        + ", ".join(str(o) for o in offsets) + "];",
        "",
        "pub static TZ_BLOB: &[u8] = &[",
    ]
    for i in range(0, len(blob), 24):
        lines.append("    " + ",".join(str(b) for b in blob[i:i + 24]) + ",")
    lines.append("];")
    out = pathlib.Path(__file__).parent.parent / \
        "crates/sundial-core/src/tz_data.rs"
    out.write_text("\n".join(lines) + "\n")
    print("wrote", out, out.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
