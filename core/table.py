"""core/table.py - the few table operations the scoring functions use, on numpy alone, so the core does not need pandas.

skills.py and inputs.py were written against pandas and are copied unchanged from the fit's scripts; they import this module under the name they used for pandas. Only what
they use is here: a table of equally long numpy columns (DataFrame) and a column (Series), with the same results as pandas gives for these calls (checked by test_skills.py,
test_rulers.py and test_calls.py: every field of every note identical)."""
import numpy as np
def isna(x): return x is None or (isinstance(x, (float, np.floating)) and x != x)
def _nanmask(a): return np.isnan(a) if a.dtype.kind == 'f' else np.zeros(len(a), bool)
class Series:
    def __init__(s, values): s.values = values.values if isinstance(values, Series) else np.asarray(values)
    def __len__(s): return len(s.values)
    def __iter__(s): return iter(s.values.tolist())   # plain Python numbers, as pandas hands them out
    def __getitem__(s, k): return s.values[k]
    def fillna(s, x):
        a = s.values
        if a.dtype.kind != 'f': return Series(a)
        x = x.values if isinstance(x, Series) else x; return Series(np.where(np.isnan(a), x, a).astype(a.dtype))
    def isin(s, vals): return Series(np.isin(s.values, list(vals)))
    def astype(s, t): return Series(s.values.astype(t))
    def shift(s, k):
        a = s.values.astype(float); out = np.full(len(a), np.nan); out[k:] = a[:len(a) - k] if k else a; return Series(out)
    def rolling(s, window, min_periods=None): return _Rolling(s.values.astype(float), window, window if min_periods is None else min_periods)
    def rank(s, pct=False):
        """average rank among the values that are numbers (ties share the mean of their places); as a share of their count when pct"""
        a = s.values.astype(float); ok = ~np.isnan(a); out = np.full(len(a), np.nan); v = a[ok]
        if len(v):
            u, inv, cnt = np.unique(v, return_inverse=True, return_counts=True); below = np.cumsum(cnt) - cnt; r = (below + (cnt + 1) / 2.0)[inv]; out[ok] = r / len(v) if pct else r
        return Series(out)
    def groupby(s, keys): return _Groups(s.values, np.asarray(keys))
class _Rolling:
    def __init__(s, a, w, mp): s.a, s.w, s.mp = a, w, mp
    def median(s):
        a = s.a; out = np.full(len(a), np.nan)
        for i in range(len(a)):
            v = a[max(0, i - s.w + 1):i + 1]; v = v[~np.isnan(v)]
            if len(v) >= s.mp: out[i] = np.median(v)
        return Series(out)
class _Groups:
    def __init__(s, a, k): s.a, s.k = a, k
    def transform(s, how):
        f = {'min': np.min, 'max': np.max, 'mean': np.mean}[how]; out = np.empty(len(s.a), float)
        for g in np.unique(s.k): j = s.k == g; out[j] = f(s.a[j].astype(float))   # worked out in 64 bits, then given the column's own type, as pandas does
        return Series(out.astype(s.a.dtype) if s.a.dtype.kind == 'f' else out)
class DataFrame:
    def __init__(s, cols=None): object.__setattr__(s, '_c', {k: np.asarray(v) for k, v in (cols or {}).items()})
    @property
    def columns(s): return list(s._c)
    def __len__(s): return len(next(iter(s._c.values()))) if s._c else 0
    def __contains__(s, k): return k in s._c
    def __getattr__(s, k):
        try: return Series(object.__getattribute__(s, '_c')[k])
        except KeyError: raise AttributeError(k)
    def __getitem__(s, k):
        if isinstance(k, str): return Series(s._c[k])
        if isinstance(k, list): return DataFrame({c: s._c[c] for c in k})
        k = np.asarray(k); return DataFrame({c: v[k] for c, v in s._c.items()})   # a yes / no array: the rows where it is yes
    def __setitem__(s, k, v):
        v = v.values if isinstance(v, Series) else v; s._c[k] = np.full(len(s), v) if np.ndim(v) == 0 else np.asarray(v)
    def copy(s): return DataFrame({k: v.copy() for k, v in s._c.items()})
    def drop(s, columns): return DataFrame({k: v for k, v in s._c.items() if k not in columns})
    def set_index(s, k): return _Indexed(s, k)
    def itertuples(s, index=True, name='Row'):
        """one row at a time with plain Python numbers; by field name (r.jump_r) unless name is None"""
        rows = zip(*[v.tolist() for v in s._c.values()])
        if name is None: return rows
        import collections; R = collections.namedtuple('Row', list(s._c), rename=True); return (R(*t) for t in rows)
class _Indexed:
    def __init__(s, d, k): s.d, s.k = d, k
    def reindex(s, idx):
        where = {int(v): i for i, v in enumerate(s.d._c[s.k].tolist())}; j = np.array([where.get(int(v), -1) for v in idx], int); miss = j < 0; out = {}
        for c, v in s.d._c.items():
            if c == s.k: continue
            a = v[np.where(miss, 0, j)]
            if miss.any(): a = a.astype(float); a[miss] = np.nan
            out[c] = a
        return DataFrame(out)
