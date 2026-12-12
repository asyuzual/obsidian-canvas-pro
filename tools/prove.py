"""Check the mathematical models for Canvas in Flow, using z3-solver.

Each proof asks for a counterexample under the listed preconditions. This
checks the models, not the DOM, floating-point arithmetic or the TS compiler.
"""

import z3 as z


def prove(name, assumptions, claim):
    solver = z.Solver()
    solver.set(timeout=10000)
    solver.add(*assumptions, z.Not(claim))
    result = solver.check()
    if result != z.unsat:
        detail = solver.model() if result == z.sat else solver.reason_unknown()
        raise AssertionError((name, result, detail))
    print("UNSAT", name)


def counterexample(name, *constraints):
    solver = z.Solver()
    solver.add(*constraints)
    if solver.check() != z.sat:
        raise AssertionError(name)
    print("SAT", name, solver.model())


def maximum(a, b):
    return z.If(a > b, a, b)


def minimum(a, b):
    return z.If(a < b, a, b)


# A squared distance to a segment is a*t^2 - 2*b*t + constant.
# a is length squared and b is the dot product. When a=0, b=0.
a, b, t, u = z.Reals("a b t u")
closest = z.Or(z.And(t == 0, b <= 0), z.And(t == 1, b >= a),
               z.And(0 < t, t < 1, a * t == b))
prove("clamped projection minimizes segment distance",
      [a >= 0, z.Implies(a == 0, b == 0), 0 <= u, u <= 1, closest],
      a * t * t - 2 * b * t <= a * u * u - 2 * b * u)

# Repeat this one-dimensional statement on X and Y. All contour points of
# one stroke fall within its min/max box. The norm bounds each coordinate.
lo, hi, start, end, p, q, w, tol = z.Reals("lo hi start end p q w tol")
prove("segment projects inside its box",
      [lo <= start, start <= hi, lo <= end, end <= hi, 0 <= t, t <= 1,
       p == start + t * (end - start)], z.And(lo <= p, p <= hi))
pad = 65 + w / 2
prove("each hit is in an indexed cell, including negative cells",
      [lo <= p, p <= hi, w > 0, 0 <= tol, tol <= 64,
       z.Abs(q - p) <= tol + w / 2],
      z.And(z.ToInt((lo - pad) / 192) <= z.ToInt(q / 192),
            z.ToInt(q / 192) <= z.ToInt((hi + pad) / 192)))
# Induction over the order of the path list. A rejected item cannot hit.
old, filtered, index = z.Ints("old filtered index")
hit, included = z.Bools("hit included")
prove("newest hit retained by stable filtering",
      [old == filtered, z.Implies(hit, included)],
      z.If(hit, index, old) == z.If(z.And(included, hit), index, filtered))

zoom, goal = z.Reals("zoom goal")
result = zoom + maximum(0, goal - zoom)
prove("zoom is monotone, bounded and idempotent",
      [goal <= 1, zoom <= 1],
      z.And(zoom <= result, result <= 1, result >= goal,
            maximum(0, goal - result) == 0))

# max scores over all competitors. l and r describe one competitor.
left, right, lm, rm, both, L, R = z.Ints("left right lm rm both L R")
prove("unchanged competitor does not meet the context thresholds",
      [left <= lm, right <= rm, minimum(left, right) <= both],
      z.Not(z.Or(left >= lm + 1, right >= rm + 1,
                 minimum(left, right) >= both + 1)))
prove("only full context attains the maximum score",
      [left <= L, right <= R, left + right == L + R],
      z.And(left == L, right == R))

# A card becomes checked after either a match or an explicit null decision.
eligible, found, bound, reviewed = z.Bools("eligible found bound reviewed")
def migrate(anchor, checked):
    change = z.And(eligible, z.Not(anchor), z.Not(checked))
    return z.Or(anchor, z.And(change, found)), z.Or(checked, z.And(change, z.Not(found)))


first = migrate(bound, reviewed)
second = migrate(*first)
prove("migration is idempotent per eligible stroke", [],
      z.And(first[0] == second[0], first[1] == second[1]))
x, y, value, prior, other = z.Ints("x y value prior other")
state = z.Array("state", z.IntSort(), z.IntSort())
prove("edits on different IDs commute",
      [x != y], z.Store(z.Store(state, x, value), y, other) ==
      z.Store(z.Store(state, y, other), x, value))
prove("undo restores edited ID and preserves all other IDs",
      [prior == z.Select(state, x)], z.Store(z.Store(state, x, value), x, prior) == state)
rightmost, card_right = z.Reals("rightmost card_right")
prove("row fallback leaves a positive gap in exact arithmetic",
      [card_right <= rightmost], rightmost + 40 > card_right)

# A nonempty uniform selection is the induction case after a mixed toggle.
hidden, another = z.Bools("hidden another")
target = z.Or(z.Not(hidden), z.Not(another))
prove("a uniform toggle reverses exactly", [hidden == another], target == z.Not(hidden))
counterexample("toggling twice does not restore mixed state",
               hidden != another, z.Or(z.Not(target) != hidden, z.Not(target) != another))
counterexample("duplicate ID cannot distinguish delete-one from delete-all",
               x == y, z.Select(state, x) == 1, z.Select(z.Store(state, x, 0), y) != 1)

# Model the completion handler of a single published promise. An in-flight
# call cannot detach. Failures leave it open. A successful copy is terminal.
done, saved, snapshot, wrote = z.Bools("done saved snapshot wrote")
count = z.Int("count")
close_now = z.And(z.Not(done), z.Or(saved, z.And(snapshot, wrote)))
next_count = z.If(close_now, count + 1, count)
prove("at most one detach, only after a successful save or copy",
      [count == z.If(done, 1, 0)],
      z.And(next_count <= 1, z.Implies(next_count > count, z.Or(saved, wrote)),
            next_count == z.If(z.Or(done, close_now), 1, 0)))
n, width = z.Ints("n width")
prove("UTF-8 recovery filename is below 255 bytes",
      [0 <= n, n <= 40, 1 <= width, width <= 4],
      n * width + len(" - recovery ") + 36 + len(".excalidraw") < 255)
