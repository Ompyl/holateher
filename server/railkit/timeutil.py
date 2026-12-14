"""Central European time (CET/CEST) without tzdata - enough for ÖBB, DB, ŽSR, MÁV, ČD, PKP ... timestamps."""
import calendar
import datetime as dt


def _last_sunday(year, month):
    last = calendar.monthrange(year, month)[1]
    d = dt.date(year, month, last)
    return d - dt.timedelta(days=(d.weekday() + 1) % 7)


def cet_offset_hours(local):
    """1 (CET) or 2 (CEST) for a naive local datetime."""
    start = dt.datetime.combine(_last_sunday(local.year, 3), dt.time(2))
    end = dt.datetime.combine(_last_sunday(local.year, 10), dt.time(3))
    return 2 if start <= local < end else 1


def cet_to_epoch(text, fmt="%d.%m.%Y %H:%M"):
    """'21.11.2026 22:00' (Central European local time) -> unix time, or None."""
    try:
        local = dt.datetime.strptime(text.strip(), fmt)
    except (AttributeError, ValueError):
        return None
    return calendar.timegm((local - dt.timedelta(hours=cet_offset_hours(local))).timetuple())


def epoch_to_cet(ts):
    """unix time -> naive Central European local datetime."""
    utc = dt.datetime.fromtimestamp(ts, dt.timezone.utc).replace(tzinfo=None)  # utcfromtimestamp is deprecated
    guess = utc + dt.timedelta(hours=1)
    return utc + dt.timedelta(hours=cet_offset_hours(guess))
