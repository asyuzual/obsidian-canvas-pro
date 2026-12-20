"""Check the mathematical models for Canvas Pro, using z3-solver.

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

# The spatial filter tests both axes independently. A segment's closest
# point lies inside the contour box, as proved above. No grid is required.
radius = z.Real("radius")
prove("tight eraser bounds cannot reject a hit",
      [radius >= 0, lo <= p, p <= hi, (p - q) ** 2 <= radius ** 2],
      z.And(lo - radius - 1 <= q, q <= hi + radius + 1))

# A model of two panes sharing an ID but holding different revisions.
source_id, peer_id, source_width, peer_width = z.Ints(
    "source_id peer_id source_width peer_width")
same_id = source_id == peer_id
geometry, anchor, crossing = z.Bools("geometry anchor crossing")
same_version = z.And(geometry, anchor, crossing, source_width == peer_width)
remove = z.And(same_id, same_version)
counterexample("ID alone permits erasing another revision",
               same_id, source_width > 0, peer_width > source_width)
prove("a mismatched stroke survives the erase step", [z.Not(same_version)],
      z.If(remove, z.IntVal(-1), peer_id) == peer_id)

# Review by captured IDs. For an arbitrary live element, owner is its
# unique current ID. The two lookup orders should give the same answer.
owner, cached = z.Ints("owner cached")
selected = z.Array("selected", z.IntSort(), z.BoolSort())
elements = z.Array("elements", z.IntSort(), z.IntSort())
live = z.Select(elements, owner)
reuse = z.Select(elements, cached) == live
chosen = z.If(reuse, cached, owner)
prove("scoped owner repair equals fresh selection filtering",
      [z.Implies(reuse, cached == owner)],
      z.Select(selected, chosen) == z.Select(selected, owner))
counterexample("a mounted element need not retain its previous owner",
               z.Not(reuse), z.Select(selected, owner), z.Not(z.Select(selected, cached)))

# PreviewFiles checks the revision again after each callback. A positive
# number of content invalidations during a read or render supersedes it.
revision, updates, indexed, total = z.Ints("revision updates indexed total")
prove("a superseded preview cannot deliver to the next subscriber",
      [updates > 0], revision + updates != revision)
section = z.Bool("section")
prove("unsubscribe preserves the indexed-subscriber count",
      [total > 0, 0 <= indexed, indexed <= total,
       z.If(section, indexed > 0, indexed < total)],
      z.And(0 <= indexed - z.If(section, 1, 0),
            indexed - z.If(section, 1, 0) <= total - 1))

# Treat a node, its side, and its nested path as one physical endpoint.
# For an imported backwards arrow the first reversal also normalizes it.
forward, backwards = z.Bools("forward backwards")
start_id, end_id = z.Ints("start_id end_id")
first_ids = (z.If(forward, end_id, start_id), z.If(forward, start_id, end_id))
original_tail = z.If(backwards, end_id, start_id)
original_tip = z.If(backwards, start_id, end_id)
prove("one reversal swaps logical endpoints in either encoding",
      [z.Xor(forward, backwards)],
      z.And(first_ids[0] == original_tip, first_ids[1] == original_tail))
prove("two reversals restore a canonical edge", [forward],
      z.And(first_ids[1] == start_id, first_ids[0] == end_id))
counterexample("canonicalization does not preserve backwards serialization",
               z.Not(forward), start_id != end_id, first_ids[1] != start_id)

# Table toggles start at (row=true, column=false). Omission of the default
# setting is lossless. Even toggle counts cancel independently on each axis.
rows, cols = z.Ints("rows cols")
row, col = rows % 2 == 0, cols % 2 == 1
stored = z.Or(z.Not(row), col)
prove("sparse header serialization preserves both axes", [],
      z.And(z.If(stored, row, True) == row, z.If(stored, col, False) == col))
prove("header parity induction step", [rows >= 0, cols >= 0],
      z.And(((rows + 1) % 2 == 0) == z.Not(row),
            ((cols + 1) % 2 == 1) == z.Not(col)))
saved_line, other_line = z.Ints("saved_line other_line")
busy = z.Array("busy", z.IntSort(), z.BoolSort())
prove("restoring a distinct header cannot change another line's occupancy",
      [saved_line != other_line],
      z.Select(z.Store(busy, saved_line, True), other_line) ==
      z.Select(busy, other_line))

# Clamp in one dimension, applied independently to horizontal and vertical
# placement. Fitting the menu is a real precondition on small panes.
pane, size, preferred = z.Reals("pane size preferred")
room = pane - size
inset = maximum(0, minimum(6, room / 2))
placed = maximum(inset, minimum(preferred, room - inset))
prove("a fitting toolbar remains in its viewport", [0 < size, size <= pane],
      z.And(placed >= 0, placed + size <= pane))
counterexample("an oversized toolbar cannot fit",
               pane > 0, size > pane, placed + size > pane)

# A blank row after the first retains the full native line height. Model
# consecutive Returns after the initial Markdown line has finished wrapping.
font, gap, line = z.Reals("font gap line")
blanks = z.Int("blanks")
spacing = maximum(font * 7 / 10, gap)


def advance(k):
    return spacing + (k - 1) * line


prove("a zero-gap theme still leaves an editable first row",
      [font > 0], spacing > 0)
prove("every additional blank advances by one line",
      [blanks >= 1, line > 0], advance(blanks + 1) - advance(blanks) == line)

# A focus change is independent of the IME. Composition start cancels an
# existing timer. Focusout and blur cannot commit an intermediate candidate.
composing, blur, confirmed, pending_timer = z.Bools(
    "composing blur confirmed pending_timer")
active = z.And(composing, z.Not(confirmed))
legacy_flush = z.And(blur, z.Not(z.And(active, z.Not(blur))))
flush = z.And(z.Or(blur, pending_timer), z.Not(active))
counterexample("treating blur as confirmation stores an uncommitted candidate",
               composing, z.Not(confirmed), legacy_flush)
prove("a save during composition requires confirmation",
      [composing, flush], confirmed)

# Optimistic comment updates compare the displayed quote and context.
# Two comments can have the same ID, quote and body after a restore.
live_anchor, draft_anchor = z.Ints("live_anchor draft_anchor")
same_fields, locked = z.Bools("same_fields locked")
old_write = z.And(same_fields, z.Not(locked))
new_write = z.And(old_write, live_anchor == draft_anchor)
counterexample("an unchanged quote can move to a different passage",
               old_write, live_anchor != draft_anchor)
committed = z.If(new_write, value, prior)
prove("a changed comment anchor preserves the current body",
      [live_anchor != draft_anchor], committed == prior)

# A discarded generation must not advance a load, even when its path is
# unchanged. Model a host replacement between starting and finishing I/O.
file_before, file_after = z.Ints("file_before file_after")
same_path, opened = z.Bools("same_path opened")
counterexample("equal paths do not imply identical files",
               opened, same_path, file_before != file_after)
depth = z.Int("depth")
next_depth = z.If(z.And(opened, file_before == file_after), depth + 1, depth)
prove("opening a replaced file cannot push an ancestor",
      [file_before != file_after], next_depth == depth)

# Real addition above does not imply strict progress in binary64. At 2^60
# the next greater representable value is already 256 units away.
large = z.FP("large", z.Float64())
counterexample("positive width can collapse at large canvas coordinates",
               large == z.FPVal(2 ** 60, z.Float64()),
               z.fpEQ(large, z.fpAdd(z.RNE(), large, z.FPVal(40, z.Float64()))))

# Recent colors. The input is an already normalized list of at most six
# pairwise distinct entries. -1 encodes a vacant slot. A seventh color value
# suffices to represent any fresh choice by equality alone.
n, chosen = z.Ints("palette_size chosen")
colors = [z.Int("slot_%d" % i) for i in range(6)]
valid = [0 <= n, n <= 6, chosen >= 0]
for i, color in enumerate(colors):
    valid.append(z.If(i < n, color >= 0, color == -1))
    for earlier in colors[:i]:
        valid.append(z.Implies(i < n, earlier != color))
# Prepend the selection. Once its former position has been skipped,
# the remaining colors stay at their previous indices.
recent = [chosen]
for i in range(1, 6):
    seen = z.Or(*[x == chosen for x in colors[:i]])
    recent.append(z.If(seen, colors[i], colors[i-1]))
live = z.Sum([z.If(x >= 0, 1, 0) for x in recent])
present = z.Or(*[x == chosen for x in colors])
prove("recent palette keeps capacity and has no holes", valid,
      z.And(live == z.If(present, n, minimum(6, n+1)),
            *[z.Or(recent[i] >= 0, recent[i+1] == -1) for i in range(5)]))
prove("recent palette never duplicates a live color", valid,
      z.And(*[z.Or(a < 0, a != b) for i, a in enumerate(recent)
              for b in recent[:i]]))
# Each former rank is unchanged if the picked item used to precede it.
for i, color in enumerate(colors):
    earlier = z.Or(*[x == chosen for x in colors[:i]])
    shifted = recent[i+1] == color if i < 5 else z.Not(
        z.Or(*[x == color for x in recent]))
    prove("stable palette rank %d" % i, valid + [i < n, color != chosen],
          z.If(earlier, recent[i] == color, shifted))

# A card's text can change synchronously as the host flushes history.
# The array models a record with independent fields and immutable snapshots.
body, flag, new_body, new_flag = z.Ints("body flag new_body new_flag")
after_flush = z.Store(state, body, new_body)
stale_write = z.Store(state, flag, new_flag)
counterexample("pre-flush merge discards a newly committed field",
               body != flag, z.Select(stale_write, body) != new_body)
prove("post-flush merge preserves every unrelated field",
      [body != flag],
      z.Select(z.Store(after_flush, flag, new_flag), body) == new_body)

# SVG text measurements use one viewBox coordinate system.
width, measured = z.Reals("rect_width measured_text")
fitted = minimum(measured, width-16)
prove("a fitted label has eight units per side and never grows",
      [width > 16, measured > 0],
      z.And(fitted > 0, fitted <= measured, (width-fitted)/2 >= 8))
counterexample("larger fonts can overflow a fixed rectangle",
               width == 613, measured == 576,
               measured <= width, measured * 109 > width * 100)

# With no guard, any complete context beats every partial match.
# A pair of maximum-score occurrences is sufficient to reject a location.
prove("a partial context cannot beat a complete one",
      [left <= L, right <= R, z.Or(left < L, right < R)],
      left + right < L + R)
counterexample("non-overlapping search misses a tied comment",
               z.IndexOf(z.StringVal("aaa"), z.StringVal("aa"), 1) == 1,
               z.IndexOf(z.StringVal("aaa"), z.StringVal("aa"), 2) == -1)
