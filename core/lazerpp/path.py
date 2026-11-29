# Translated from osu!framework (PathApproximator, CircularArcProperties) and
# osu! (SliderPath). Copyright (c) ppy Pty Ltd. MIT licence: see NOTICE.md.
"""Slider paths: control points to a line of small straight pieces, as osu! does it."""
import bisect
import math

BEZIER_TOLERANCE = 0.25
CATMULL_DETAIL = 50
CIRCULAR_ARC_TOLERANCE = 0.1

LINEAR, PERFECT, CATMULL, BEZIER = "L", "P", "C", "B"


def _almost(a, b, eps=1e-3):
    return abs(a - b) <= eps


def _bspline_to_bezier(points, degree):
    points = list(points)
    result = []
    n = len(points) - 1
    degree = min(degree, n)
    if degree == n:
        result.append(points)
    else:
        for i in range(n - degree):
            sub = [None] * (degree + 1)
            sub[0] = points[i]
            for j in range(degree - 1):
                sub[j + 1] = points[i + 1]
                for k in range(1, degree - j):
                    l = min(k, n - degree - i)
                    a, b = points[i + k], points[i + k + 1]
                    points[i + k] = ((l * a[0] + b[0]) / (l + 1), (l * a[1] + b[1]) / (l + 1))
            sub[degree] = points[i + 1]
            result.append(sub)
        result.append(points[n - degree:])
        result.reverse()  # `new Stack(result)` reverses, so the first segment is popped first
    return result, degree


def _flat_enough(cp):
    for i in range(1, len(cp) - 1):
        x = cp[i - 1][0] - 2 * cp[i][0] + cp[i + 1][0]
        y = cp[i - 1][1] - 2 * cp[i][1] + cp[i + 1][1]
        if x * x + y * y > BEZIER_TOLERANCE * BEZIER_TOLERANCE * 4:
            return False
    return True


def _subdivide(cp, l, r, buf, count):
    mid = buf
    for i in range(count):
        mid[i] = cp[i]
    for i in range(count):
        l[i] = mid[0]
        r[count - i - 1] = mid[count - i - 1]
        for j in range(count - i - 1):
            mid[j] = ((mid[j][0] + mid[j + 1][0]) / 2, (mid[j][1] + mid[j + 1][1]) / 2)


def _approximate(cp, output, buf1, buf2, count):
    l, r = buf2, buf1
    _subdivide(cp, l, r, buf1, count)
    for i in range(count - 1):
        l[count + i] = r[i + 1]
    output.append(cp[0])
    for i in range(1, count - 1):
        k = 2 * i
        output.append((0.25 * (l[k - 1][0] + 2 * l[k][0] + l[k + 1][0]), 0.25 * (l[k - 1][1] + 2 * l[k][1] + l[k + 1][1])))


def bspline(points, degree):
    if len(points) < 2:
        return list(points)
    degree = min(degree, len(points) - 1)
    output = []
    to_flatten, degree = _bspline_to_bezier(points, degree)
    to_flatten = [list(s) for s in to_flatten]
    free = []
    buf1 = [None] * (degree + 1)
    buf2 = [None] * (degree * 2 + 1)
    left = buf2
    while to_flatten:
        parent = to_flatten.pop()
        if _flat_enough(parent):
            _approximate(parent, output, buf1, buf2, degree + 1)
            free.append(parent)
            continue
        right = free.pop() if free else [None] * (degree + 1)
        _subdivide(parent, left, right, buf1, degree + 1)
        for i in range(degree + 1):
            parent[i] = left[i]
        to_flatten.append(right)
        to_flatten.append(parent)
    output.append(points[-1])
    return output


def bezier(points):
    return bspline(points, max(1, len(points) - 1))


def _catmull_point(v1, v2, v3, v4, t):
    t2 = t * t
    t3 = t * t2
    return tuple(
        0.5 * (2 * v2[k] + (-v1[k] + v3[k]) * t + (2 * v1[k] - 5 * v2[k] + 4 * v3[k] - v4[k]) * t2 + (-v1[k] + 3 * v2[k] - 3 * v3[k] + v4[k]) * t3)
        for k in (0, 1)
    )


def catmull(points):
    out = []
    n = len(points)
    for i in range(n - 1):
        v1 = points[i - 1] if i > 0 else points[i]
        v2 = points[i]
        v3 = points[i + 1] if i < n - 1 else (2 * v2[0] - v1[0], 2 * v2[1] - v1[1])
        v4 = points[i + 2] if i < n - 2 else (2 * v3[0] - v2[0], 2 * v3[1] - v2[1])
        for c in range(CATMULL_DETAIL):
            out.append(_catmull_point(v1, v2, v3, v4, c / CATMULL_DETAIL))
            out.append(_catmull_point(v1, v2, v3, v4, (c + 1) / CATMULL_DETAIL))
    return out


class Arc:
    """The circle through three points (CircularArcProperties)."""

    def __init__(self, pts):
        a, b, c = pts
        self.valid = False
        if _almost(0, (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1])):
            return
        d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
        asq = a[0] ** 2 + a[1] ** 2
        bsq = b[0] ** 2 + b[1] ** 2
        csq = c[0] ** 2 + c[1] ** 2
        self.centre = (
            (asq * (b[1] - c[1]) + bsq * (c[1] - a[1]) + csq * (a[1] - b[1])) / d,
            (asq * (c[0] - b[0]) + bsq * (a[0] - c[0]) + csq * (b[0] - a[0])) / d,
        )
        da = (a[0] - self.centre[0], a[1] - self.centre[1])
        dc = (c[0] - self.centre[0], c[1] - self.centre[1])
        self.radius = math.hypot(*da)
        self.theta_start = math.atan2(da[1], da[0])
        theta_end = math.atan2(dc[1], dc[0])
        while theta_end < self.theta_start:
            theta_end += 2 * math.pi
        self.direction = 1
        self.theta_range = theta_end - self.theta_start
        ortho = (c[1] - a[1], -(c[0] - a[0]))
        if ortho[0] * (b[0] - a[0]) + ortho[1] * (b[1] - a[1]) < 0:
            self.direction = -1
            self.theta_range = 2 * math.pi - self.theta_range
        self.valid = True

    def points_needed(self):
        if 2 * self.radius <= CIRCULAR_ARC_TOLERANCE:
            return 2
        return max(2, int(math.ceil(self.theta_range / (2 * math.acos(1 - CIRCULAR_ARC_TOLERANCE / self.radius)))))


def circular_arc(points):
    pr = Arc(points)
    if not pr.valid:
        return bezier(points)
    n = pr.points_needed()
    out = []
    for i in range(n):
        fract = i / (n - 1)
        theta = pr.theta_start + pr.direction * fract * pr.theta_range
        out.append((pr.centre[0] + math.cos(theta) * pr.radius, pr.centre[1] + math.sin(theta) * pr.radius))
    return out


class SliderPath:
    """control_points: [(x, y, type or None)], relative to the slider's head. expected_distance may be None."""

    def __init__(self, control_points, expected_distance, optimise_catmull=True):
        self.control_points = control_points
        self.expected = expected_distance
        self.optimise_catmull = optimise_catmull
        self.path = []
        self.cum = []
        self.optimised_length = 0.0
        self._calculate_path()
        self._calculate_length()

    @property
    def distance(self):
        return self.cum[-1] if self.cum else 0.0

    def _sub_path(self, pts, kind):
        t, degree = kind
        if t == LINEAR:
            return list(pts)
        if t == PERFECT and len(pts) == 3:
            arc = Arc(pts)
            if arc.valid and arc.points_needed() < 1000:
                sub = circular_arc(pts)
                if sub:
                    return sub
        elif t == CATMULL:
            sub = catmull(pts)
            if not self.optimise_catmull:
                return sub
            out = []
            last_start = None
            removed = 0.0
            for i, p in enumerate(sub):
                if last_start is None:
                    out.append(p)
                    last_start = p
                    continue
                dist_from_start = math.hypot(last_start[0] - p[0], last_start[1] - p[1])
                removed += math.hypot(sub[i - 1][0] - p[0], sub[i - 1][1] - p[1])
                if dist_from_start > 6 or (i + 1) % (CATMULL_DETAIL * 2) == 0 or i == len(sub) - 1:
                    out.append(p)
                    self.optimised_length += removed - dist_from_start
                    last_start = None
                    removed = 0.0
            return out
        return bspline(pts, degree if degree else len(pts))

    def _calculate_path(self):
        cps = self.control_points
        if not cps:
            return
        vertices = [(c[0], c[1]) for c in cps]
        start = 0
        for i in range(len(cps)):
            if cps[i][2] is None and i < len(cps) - 1:
                continue
            seg = vertices[start:i + 1]
            kind = cps[start][2] or (LINEAR, None)
            if len(seg) == 1:
                self.path.append(seg[0])
            elif len(seg) > 1:
                sub = self._sub_path(seg, kind)
                skip = bool(self.path) and bool(sub) and self.path[-1] == sub[0]
                self.path.extend(sub[1:] if skip else sub)
            start = i

    def _calculate_length(self):
        length = self.optimised_length
        cum = [0.0]
        path = self.path
        for i in range(len(path) - 1):
            length += math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1])
            cum.append(length)
        self.cum = cum
        expected = self.expected
        if expected is not None and length != expected:
            if len(path) >= 2 and path[-1] == path[-2] and expected > length:
                cum.append(length)
                return
            cum.pop()
            end = len(path) - 1
            if length > expected:
                while cum and cum[-1] >= expected:
                    cum.pop()
                    path.pop(end)
                    end -= 1
            if end <= 0:
                cum.append(0.0)
                return
            dx, dy = path[end][0] - path[end - 1][0], path[end][1] - path[end - 1][1]
            norm = math.hypot(dx, dy)
            if norm > 0:
                dx, dy = dx / norm, dy / norm
            rest = expected - cum[-1]
            path[end] = (path[end - 1][0] + dx * rest, path[end - 1][1] + dy * rest)
            cum.append(expected)

    def position_at(self, progress):
        d = min(1.0, max(0.0, progress)) * self.distance
        path, cum = self.path, self.cum
        if not path:
            return (0.0, 0.0)
        i = bisect.bisect_left(cum, d)
        if i <= 0:
            return path[0]
        if i >= len(path):
            return path[-1]
        d0, d1 = cum[i - 1], cum[i]
        if _almost(d0, d1):
            return path[i - 1]
        w = (d - d0) / (d1 - d0)
        p0, p1 = path[i - 1], path[i]
        return (p0[0] + (p1[0] - p0[0]) * w, p0[1] + (p1[1] - p0[1]) * w)
